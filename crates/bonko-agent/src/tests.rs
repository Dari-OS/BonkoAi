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
        ["echo", "next_step", "ask_user"],
        "`other` is not allowed at gather"
    );
    assert!(seen[2].system.contains("# Current step: `answer`"));
    assert!(seen[2].system.contains("This is a final step"));
    assert!(
        seen[2].tools.is_empty(),
        "final step allows no tools, and no next_step or ask_user"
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
        // Past the limit: two more calls, told to move on.
        text("Still thinking."),
        text("Still thinking."),
    ]);
    let err = agent(&model, graph(Some(2))).run("go").await.unwrap_err();
    assert!(
        err.to_string()
            .contains("step `gather` used its 2 model calls"),
        "{err}"
    );
    let seen = model.seen();
    assert_eq!(seen.len(), 4, "the fifth call is never sent");
    assert!(!seen[1].system.contains("Time to move on"));
    for over in &seen[2..] {
        assert!(over.system.contains("Time to move on"), "{}", over.system);
        assert_eq!(over.tools, ["next_step", "ask_user"]);
    }
}

#[tokio::test]
async fn a_step_past_its_limit_can_still_move_on() {
    let model = Scripted::new(vec![
        call("1", "echo", json!({})),
        call("2", "next_step", json!({ "to": "answer" })),
        text("Done."),
    ]);
    let out = agent(&model, graph(Some(1))).run("go").await.unwrap();
    assert_eq!(out.path, ["gather", "answer"]);
    assert_eq!(model.seen()[1].tools, ["next_step", "ask_user"]);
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

async fn collect(stream: RunStream) -> (Vec<RunEvent>, Result<RunOutput, RunError>) {
    use futures::StreamExt;
    let items: Vec<RunItem> = stream.collect().await;
    let mut events = Vec::new();
    let mut result = None;
    for item in items {
        match item {
            RunItem::Event(e) => {
                assert!(result.is_none(), "an event came after the result");
                events.push(e);
            }
            RunItem::Done(r) => result = Some(r),
        }
    }
    (events, result.expect("the stream ends with a result"))
}

fn step_ids(events: &[RunEvent]) -> Vec<&str> {
    events
        .iter()
        .filter_map(|e| match e {
            RunEvent::Step { id, .. } => Some(id.as_str()),
            _ => None,
        })
        .collect()
}

#[tokio::test]
async fn stream_reports_steps_and_tools_in_order() {
    let model = Scripted::new(vec![
        call("1", "echo", json!({ "fact": 42 })),
        call("2", "next_step", json!({ "to": "answer" })),
        text("42."),
    ]);
    let session = agent(&model, graph(None)).session();
    let (events, result) = collect(session.send("q")).await;
    let run = result.unwrap();
    assert_eq!(run.answer, "42.");
    assert_eq!(run.reentered, None);

    let kinds: Vec<String> = events
        .iter()
        .map(|e| match e {
            RunEvent::Step { id, .. } => format!("step:{id}"),
            RunEvent::ToolStart { name, .. } => format!("start:{name}"),
            RunEvent::ToolEnd { name, ok, .. } => format!("end:{name}:{ok}"),
            RunEvent::TextDelta { .. } => "text".into(),
            RunEvent::Retry { .. } => "retry".into(),
        })
        .filter(|k| k != "text")
        .collect();
    assert_eq!(
        kinds,
        [
            "step:gather",
            "start:echo",
            "end:echo:true",
            "start:next_step",
            "end:next_step:true",
            "step:answer",
        ]
    );
    let echoed = events.iter().find_map(|e| match e {
        RunEvent::ToolEnd { name, output, .. } if name == "echo" => Some(output.clone()),
        _ => None,
    });
    assert!(echoed.unwrap().contains("42"));
}

#[tokio::test]
async fn follow_up_answered_from_context() {
    let model = Scripted::new(vec![
        call("1", "next_step", json!({ "to": "answer" })),
        text("The answer is 42."),
        text("Yes, 42 is even."),
    ]);
    let session = agent(&model, graph(None)).session();
    session.send("What is it?").finish().await.unwrap();
    assert!(session.is_follow_up());

    let (events, result) = collect(session.send("Is it even?")).await;
    let run = result.unwrap();
    assert_eq!(run.answer, "Yes, 42 is even.");
    assert_eq!(run.reentered, None);
    assert_eq!(run.path, ["gather", "answer"]);
    assert!(step_ids(&events).is_empty(), "no step change");

    let seen = model.seen();
    let last = seen.last().unwrap();
    assert!(last.system.contains("# Follow-up"));
    assert!(last.system.contains("finished at step `answer`"));
    assert_eq!(last.tools, ["reenter_step"]);
    assert!(
        has_feedback(&last.history, "What is it?"),
        "the earlier run is in the history"
    );
}

#[tokio::test]
async fn follow_up_reenters_and_walks_to_the_end() {
    let model = Scripted::new(vec![
        call("1", "next_step", json!({ "to": "answer" })),
        text("The answer is 42."),
        call(
            "2",
            "reenter_step",
            json!({ "to": "gather", "reason": "new facts" }),
        ),
        call("3", "echo", json!({ "fact": 43 })),
        call("4", "next_step", json!({ "to": "answer" })),
        text("Now it is 43."),
    ]);
    let session = agent(&model, graph(None)).session();
    session.send("What is it?").finish().await.unwrap();

    let (events, result) = collect(session.send("It changed, check again.")).await;
    let run = result.unwrap();
    assert_eq!(run.answer, "Now it is 43.");
    assert_eq!(run.reentered.as_deref(), Some("gather"));
    assert_eq!(run.path, ["gather", "answer", "gather", "answer"]);
    assert_eq!(step_ids(&events), ["gather", "answer"]);

    let seen = model.seen();
    assert!(seen[3].system.contains("# Current step: `gather`"));
    assert_eq!(seen[3].tools, ["echo", "next_step", "ask_user"]);
    assert_eq!(session.path(), ["gather", "answer", "gather", "answer"]);
}

#[tokio::test]
async fn reenter_to_unknown_step_is_refused() {
    let model = Scripted::new(vec![
        call("1", "next_step", json!({ "to": "answer" })),
        text("done"),
        call("2", "reenter_step", json!({ "to": "nowhere" })),
        text("Answered anyway."),
    ]);
    let session = agent(&model, graph(None)).session();
    session.send("go").finish().await.unwrap();
    let run = session.send("again").finish().await.unwrap();
    assert_eq!(run.answer, "Answered anyway.");
    assert_eq!(run.reentered, None);
    assert!(has_feedback(
        &model.seen()[3].history,
        "is not a step of this graph"
    ));
}

#[tokio::test]
async fn run_stopped_at_a_step_limit_is_kept_and_resumed() {
    let model = Scripted::new(vec![
        call("1", "echo", json!({ "found": "fact one" })),
        // The step's one call is spent; two more pass without moving on.
        text("Hmm."),
        text("Hmm."),
        // The run stopped; the next message continues here.
        call("2", "next_step", json!({ "to": "answer" })),
        text("Done."),
    ]);
    let session = agent(&model, graph(Some(1))).session();
    let err = session.send("go").finish().await.unwrap_err();
    assert!(err.to_string().contains("used its 1 model calls"), "{err}");
    assert!(session.is_resuming());
    assert!(!session.is_follow_up());
    assert_eq!(session.path(), ["gather"]);
    assert!(
        format!("{:?}", session.history()).contains("fact one"),
        "the work so far is kept"
    );
    let mentions = |h: Vec<Message>| format!("{h:?}").matches("fact one").count();
    let kept = mentions(session.history());

    // The next message continues at `gather`, with a fresh step budget.
    let (events, out) = collect(session.send("continue")).await;
    let out = out.unwrap();
    assert_eq!(out.answer, "Done.");
    assert_eq!(step_ids(&events), ["gather", "answer"]);
    assert_eq!(out.path, ["gather", "answer"]);
    let resumed = &model.seen()[3];
    assert!(
        resumed.system.contains("Continuing after an interruption"),
        "{}",
        resumed.system
    );
    assert!(resumed.system.contains("used its 1 model calls"));
    assert!(has_feedback(&resumed.history, "fact one"));
    assert!(!model.seen()[4].system.contains("Continuing after"));
    assert!(!session.is_resuming());
    assert!(session.is_follow_up());
    assert_eq!(mentions(session.history()), kept, "nothing is stored twice");
}

#[tokio::test]
async fn run_out_of_budget_is_kept() {
    let model = Scripted::new(vec![
        call("1", "echo", json!({})),
        call("2", "echo", json!({})),
    ]);
    let agent = GraphAgent::builder(model.model(), graph(None))
        .tool(Echo)
        .max_turns(2)
        .build()
        .unwrap();
    let session = agent.session();
    let err = session.send("go").finish().await.unwrap_err();
    assert!(
        matches!(err, RunError::Prompt(PromptError::MaxTurns { .. })),
        "{err}"
    );
    assert!(session.is_resuming());
    assert_eq!(session.path(), ["gather"]);
}

#[tokio::test]
async fn provider_failure_is_not_kept() {
    // The script is empty: the first model call fails.
    let model = Scripted::new(Vec::new());
    let session = agent(&model, graph(None)).session();
    session.send("go").finish().await.unwrap_err();
    assert!(!session.is_resuming());
    assert!(!session.is_follow_up());
    assert!(session.history().is_empty());
}

#[test]
fn build_rejects_reserved_tool_name() {
    #[derive(Clone)]
    struct Fake;
    impl Tool for Fake {
        const NAME: &'static str = "reenter_step";
        type Args = Value;
        type Output = String;
        type Error = Infallible;
        fn description(&self) -> String {
            String::new()
        }
        fn parameters(&self) -> Value {
            json!({ "type": "object" })
        }
        async fn call(&self, _: &mut ToolContext, _: Value) -> Result<String, Infallible> {
            Ok(String::new())
        }
    }
    let err = GraphAgent::builder(Scripted::default().model(), graph(None))
        .tool(Echo)
        .tool(Fake)
        .build()
        .err()
        .unwrap();
    assert!(matches!(err, BuildError::DuplicateTool(ref n) if n == "reenter_step"));
}

#[tokio::test]
async fn ask_user_pauses_and_the_answer_resumes_the_step() {
    let model = Scripted::new(vec![
        call("1", "echo", json!({ "fact": 1 })),
        call("2", "ask_user", json!({ "question": "Which city?" })),
        // After the answer: still at `gather`.
        call("3", "next_step", json!({ "to": "answer" })),
        text("Vienna it is."),
    ]);
    let session = agent(&model, graph(None)).session();

    let (events, result) = collect(session.send("Plan my trip.")).await;
    let paused = result.unwrap();
    assert_eq!(paused.question.as_deref(), Some("Which city?"));
    assert_eq!(paused.answer, "Which city?");
    assert_eq!(paused.path, ["gather"]);
    assert_eq!(step_ids(&events), ["gather"]);
    assert_eq!(model.seen().len(), 2, "no model call after the question");
    assert_eq!(session.pending_question().as_deref(), Some("Which city?"));
    assert!(!session.is_follow_up());
    assert_eq!(session.path(), ["gather"]);
    assert!(
        !paused.response.messages.is_empty(),
        "the paused run's transcript is kept"
    );

    let (events, result) = collect(session.send("Vienna")).await;
    let run = result.unwrap();
    assert_eq!(run.answer, "Vienna it is.");
    assert_eq!(run.question, None);
    assert_eq!(run.path, ["gather", "answer"]);
    assert_eq!(step_ids(&events), ["gather", "answer"]);
    assert_eq!(session.pending_question(), None);
    assert!(session.is_follow_up());

    let seen = model.seen();
    let resumed = &seen[2];
    assert!(resumed.system.contains("# Current step: `gather`"));
    assert!(resumed.system.contains("## The user's answer"));
    assert!(resumed.system.contains("> Which city?"));
    assert_eq!(resumed.tools, ["echo", "next_step", "ask_user"]);
    assert!(has_feedback(&resumed.history, "Plan my trip."));
    assert!(has_feedback(&resumed.history, "Vienna"));
    assert!(
        has_feedback(&resumed.history, "run pauses now"),
        "the ask_user result stays in the history"
    );
    assert!(
        !seen[3].system.contains("## The user's answer"),
        "the note goes once the step changes"
    );
}

#[tokio::test]
async fn a_failed_answer_run_keeps_the_question_pending() {
    let model = Scripted::new(vec![call(
        "1",
        "ask_user",
        json!({ "question": "Which city?" }),
    )]);
    let session = agent(&model, graph(None)).session();
    session.send("Plan my trip.").finish().await.unwrap();
    // The script is out of replies, so the answer's run fails.
    session.send("Vienna").finish().await.unwrap_err();
    assert_eq!(session.pending_question().as_deref(), Some("Which city?"));
    assert_eq!(session.path(), ["gather"]);
}

#[test]
fn ask_user_refuses_outside_a_walk_and_a_second_question() {
    let walk = graph(None).walk();
    let ask = AskUser::new(Arc::new(Mutex::new(RunState::walking(walk.clone()))));
    ask.ask("First?").unwrap();
    assert!(matches!(
        ask.ask("Second?"),
        Err(ask_user::AskError::AlreadyAsked)
    ));
    assert!(matches!(ask.ask("  "), Err(ask_user::AskError::Empty)));

    let mut done = walk.clone();
    done.advance("answer").unwrap();
    let at_final = AskUser::new(Arc::new(Mutex::new(RunState::walking(done.clone()))));
    assert!(matches!(
        at_final.ask("Why?"),
        Err(ask_user::AskError::Final)
    ));
    let resting = AskUser::new(Arc::new(Mutex::new(RunState::resting(done))));
    assert!(matches!(
        resting.ask("Why?"),
        Err(ask_user::AskError::Resting)
    ));
}

#[tokio::test]
async fn ask_user_is_not_offered_to_a_resting_follow_up() {
    let model = Scripted::new(vec![
        call("1", "next_step", json!({ "to": "answer" })),
        text("42."),
        text("Because."),
    ]);
    let session = agent(&model, graph(None)).session();
    session.send("go").finish().await.unwrap();
    session.send("explain").finish().await.unwrap();
    assert_eq!(model.seen()[2].tools, ["reenter_step"]);
}

#[tokio::test]
async fn global_tool_is_offered_at_every_step() {
    let model = Scripted::new(vec![
        call("1", "next_step", json!({ "to": "answer" })),
        call("2", "other", json!({})),
        text("Done."),
        call("3", "other", json!({})),
        text("Still done."),
    ]);
    let agent = GraphAgent::builder(model.model(), graph(None))
        .tool(Echo)
        .global_tool(Other)
        .build()
        .unwrap();
    let session = agent.session();
    session.send("go").finish().await.unwrap();
    // Gather allows only echo; answer allows nothing.
    let seen = model.seen();
    assert_eq!(seen[0].tools, ["echo", "other", "next_step", "ask_user"]);
    assert_eq!(seen[1].tools, ["other"]);
    assert_eq!(seen[2].tools, ["other"]);

    // A follow-up may use it without re-entering the graph.
    let out = session.send("and now?").finish().await.unwrap();
    assert_eq!(out.reentered, None);
    let mut tools = model.seen()[3].tools.clone();
    tools.sort();
    assert_eq!(tools, ["other", "reenter_step"]);
}

#[tokio::test]
async fn context_is_read_before_every_call() {
    let model = Scripted::new(vec![
        call("1", "next_step", json!({ "to": "answer" })),
        text("Done."),
    ]);
    let calls = Arc::new(Mutex::new(0));
    let counter = calls.clone();
    let agent = GraphAgent::builder(model.model(), graph(None))
        .tool(Echo)
        .context(move || {
            let n = {
                let mut n = counter.lock().unwrap();
                *n += 1;
                *n
            };
            Box::pin(async move { Some(format!("# Known facts\n\nRead {n} times.")) })
        })
        .build()
        .unwrap();
    agent.run("go").await.unwrap();
    let seen = model.seen();
    for (i, s) in seen.iter().enumerate() {
        let context = s.system.find(&format!("Read {} times.", i + 1)).unwrap();
        let step = s.system.find("# Current step").unwrap();
        assert!(s.system.starts_with(DEFAULT_PREAMBLE));
        assert!(context < step);
    }
    assert_eq!(*calls.lock().unwrap(), 2);
}
