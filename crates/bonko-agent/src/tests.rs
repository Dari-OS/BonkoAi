//! Runs against a scripted model: each model call pops the next reply and
//! records what the model was shown.

use std::collections::VecDeque;
use std::convert::Infallible;
use std::sync::{Arc, Mutex};

use futures::stream;
use rig_agent::completion::{CompletionRequest, CompletionResponse, Usage};
use rig_core::driver::{Exchange, Model, Opened, Opening, Transport};
use rig_core::error::ProviderError;
use rig_core::message::{
    AssistantContent, Message, Origin, ToolCall, ToolFunction, ToolName, UserContent,
};
use rig_core::test_utils::{MockFrame, MockScript};
use rig_core::tool::ToolContext;
use serde_json::{Value, json};

use super::*;

/// What one model call saw.
#[derive(Debug, Clone)]
struct Seen {
    system: String,
    tools: Vec<String>,
    history: Vec<Arc<Message>>,
}

#[derive(Clone, Default)]
struct Scripted {
    replies: Arc<Mutex<VecDeque<AssistantContent>>>,
    seen: Arc<Mutex<Vec<Seen>>>,
}

impl Scripted {
    fn new(replies: Vec<AssistantContent>) -> Self {
        Self {
            replies: Arc::new(Mutex::new(replies.into())),
            ..Default::default()
        }
    }

    fn model(&self) -> Model<MockScript, Scripted> {
        Model::new(MockScript::new("scripted"), self.clone())
    }

    fn seen(&self) -> Vec<Seen> {
        self.seen.lock().unwrap().clone()
    }
}

impl Transport<MockScript> for Scripted {
    fn send(&self, request: CompletionRequest, _exchange: Exchange) -> Opening<MockFrame> {
        self.seen.lock().unwrap().push(Seen {
            system: request.system_instructions().unwrap_or_default().to_owned(),
            tools: request.tools.iter().map(|t| t.name.to_string()).collect(),
            history: request.chat_history.clone(),
        });
        let Some(reply) = self.replies.lock().unwrap().pop_front() else {
            return Opening::failed(ProviderError::Provider("script ran out of replies".into()));
        };
        let response = CompletionResponse::new(
            vec![reply],
            Usage::new().total_tokens(1),
            Origin::new("test", "scripted", ""),
            Value::Null,
        );
        Opening::ready(Opened::new(stream::iter([Ok(MockFrame::Response(
            Box::new(response),
        ))])))
    }
}

fn call(id: &str, tool: &str, args: Value) -> AssistantContent {
    AssistantContent::ToolCall(ToolCall::from_wire(
        id,
        ToolFunction::new(ToolName::new(tool).unwrap(), args),
    ))
}

fn text(t: &str) -> AssistantContent {
    AssistantContent::text(t)
}

/// A tool that echoes its input.
#[derive(Clone)]
struct Echo;

impl Tool for Echo {
    const NAME: &'static str = "echo";
    type Args = Value;
    type Output = Value;
    type Error = Infallible;
    fn description(&self) -> String {
        "Echo the arguments.".into()
    }
    fn parameters(&self) -> Value {
        json!({ "type": "object" })
    }
    async fn call(&self, _ctx: &mut ToolContext, args: Value) -> Result<Value, Infallible> {
        Ok(args)
    }
}

/// A second tool, never allowed at step `gather`.
#[derive(Clone)]
struct Other;

impl Tool for Other {
    const NAME: &'static str = "other";
    type Args = Value;
    type Output = String;
    type Error = Infallible;
    fn description(&self) -> String {
        "Unused.".into()
    }
    fn parameters(&self) -> Value {
        json!({ "type": "object" })
    }
    async fn call(&self, _ctx: &mut ToolContext, _args: Value) -> Result<String, Infallible> {
        Ok(String::new())
    }
}

fn graph(gather_max_turns: Option<usize>) -> Graph {
    let mut spec = json!({
        "start": "gather",
        "steps": {
            "gather": {
                "title": "Gather",
                "instructions": "Collect the facts with echo.",
                "tools": ["echo"],
                "next": [{ "to": "answer", "when": "you have the facts" }]
            },
            "answer": {
                "title": "Answer",
                "instructions": "Write the answer.",
                "tools": []
            }
        }
    });
    if let Some(n) = gather_max_turns {
        spec["steps"]["gather"]["max_turns"] = json!(n);
    }
    Graph::from_json(&spec.to_string()).unwrap()
}

fn agent(model: &Scripted, graph: Graph) -> GraphAgent {
    GraphAgent::builder(model.model(), graph)
        .tool(Echo)
        .tool(Other)
        .build()
        .unwrap()
}

fn has_feedback(history: &[Arc<Message>], needle: &str) -> bool {
    history.iter().any(|m| match &**m {
        Message::User { content } => content.iter().any(|c| match c {
            UserContent::Text(t) => t.text.contains(needle),
            UserContent::ToolResult(r) => format!("{r:?}").contains(needle),
            _ => false,
        }),
        _ => false,
    })
}

#[tokio::test]
async fn walks_the_graph_and_narrows_tools_per_step() {
    let model = Scripted::new(vec![
        call("1", "echo", json!({ "fact": 42 })),
        call(
            "2",
            "next_step",
            json!({ "to": "answer", "reason": "have it" }),
        ),
        text("The answer is 42."),
    ]);
    let run = agent(&model, graph(None))
        .run("What is the answer?")
        .await
        .unwrap();

    assert_eq!(run.answer, "The answer is 42.");
    assert_eq!(run.path, ["gather", "answer"]);

    let seen = model.seen();
    assert_eq!(seen.len(), 3);
    assert!(seen[0].system.starts_with(DEFAULT_PREAMBLE));
    assert!(seen[0].system.contains("# Current step: `gather` (Gather)"));
    assert!(
        seen[0]
            .system
            .contains("- `answer` (Answer): take it when you have the facts")
    );
    assert_eq!(
        seen[0].tools,
        ["echo", "next_step"],
        "`other` is not allowed at gather"
    );
    assert!(seen[2].system.contains("# Current step: `answer`"));
    assert!(seen[2].system.contains("This is a final step"));
    assert!(
        seen[2].tools.is_empty(),
        "final step allows no tools, and no next_step"
    );
}

#[tokio::test]
async fn refused_transition_is_fed_back() {
    let model = Scripted::new(vec![
        call("1", "next_step", json!({ "to": "nowhere" })),
        call("2", "next_step", json!({ "to": "answer" })),
        text("done"),
    ]);
    let run = agent(&model, graph(None)).run("go").await.unwrap();
    assert_eq!(run.path, ["gather", "answer"]);
    let seen = model.seen();
    assert!(
        has_feedback(&seen[1].history, "Valid next steps: answer"),
        "the model saw the valid ids"
    );
    assert!(
        seen[1].system.contains("Current step: `gather`"),
        "a refused move does not advance"
    );
}

#[tokio::test]
async fn early_answer_is_sent_back() {
    let model = Scripted::new(vec![
        text("I'm done already."),
        call("1", "next_step", json!({ "to": "answer" })),
        text("Now really done."),
    ]);
    let run = agent(&model, graph(None)).run("go").await.unwrap();
    assert_eq!(run.answer, "Now really done.");
    assert!(has_feedback(
        &model.seen()[1].history,
        "which is not a final step"
    ));
}

#[tokio::test]
async fn step_max_turns_stops_the_run() {
    let model = Scripted::new(vec![
        call("1", "echo", json!({})),
        call("2", "echo", json!({})),
        call("3", "echo", json!({})),
    ]);
    let err = agent(&model, graph(Some(2))).run("go").await.unwrap_err();
    assert!(
        err.to_string()
            .contains("step `gather` used its 2 model calls"),
        "{err}"
    );
    assert_eq!(model.seen().len(), 2, "the third call is never sent");
}

#[test]
fn build_rejects_unregistered_step_tool() {
    let model = Scripted::default();
    let err = GraphAgent::builder(model.model(), graph(None))
        .build()
        .err()
        .unwrap();
    assert!(
        matches!(err, BuildError::UnknownTool { ref tool, .. } if tool == "echo"),
        "{err}"
    );
}

#[test]
fn build_rejects_duplicate_tools() {
    let model = Scripted::default();
    let err = GraphAgent::builder(model.model(), graph(None))
        .tool(Echo)
        .tool(Echo)
        .build()
        .err()
        .unwrap();
    assert!(matches!(err, BuildError::DuplicateTool(ref n) if n == "echo"));
}

#[cfg(feature = "all-tools")]
#[test]
fn example_graph_is_valid_and_uses_known_tools() {
    use bonko_tools::{Browser, ReadFile, RunJs, WebSearch};

    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/examples/research.json");
    let graph = Graph::from_path(path).unwrap();
    let model = Scripted::default();
    // Tavily is only contacted when the tool is called, so a dummy key is fine.
    GraphAgent::builder(model.model(), graph)
        .tool(ReadFile::new(".").unwrap())
        .tool(WebSearch::new(bonko_tools::TavilySearch::new("unused")))
        .tool(Browser::default())
        .tool(RunJs::new())
        .build()
        .unwrap();
}

/// Every graph in the repository's `graphs/` folder loads and only names the
/// four bundled tools.
#[cfg(feature = "all-tools")]
#[test]
fn repository_graphs_are_valid() {
    use bonko_tools::{Browser, ReadFile, RunJs, WebSearch};

    let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../graphs");
    let mut count = 0;
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.extension().is_some_and(|e| e == "json") {
            let graph =
                Graph::from_path(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
            GraphAgent::builder(Scripted::default().model(), graph)
                .tool(ReadFile::new(".").unwrap())
                .tool(WebSearch::new(bonko_tools::BraveSearch::new("unused")))
                .tool(Browser::default())
                .tool(RunJs::new())
                .build()
                .unwrap_or_else(|e| panic!("{}: {e}", path.display()));
            count += 1;
        }
    }
    assert!(count > 0, "no graphs found in {dir}");
}
