//! A rig agent that walks a JSON-defined step graph.
//!
//! Every model call sees its current step: what to do there, which tools it
//! may use, and which steps may follow with the condition for each. The model
//! moves on by calling the `next_step` tool; the run ends when the model
//! answers at a final step. When a step needs something only the user knows,
//! the model calls `ask_user`: the run pauses with that question, and the
//! session's next message, the answer, continues the walk at the same step.
//!
//! The model defaults to Grok on xAI ([`model::DEFAULT_MODEL`], key from
//! `XAI_API_KEY`); pass any rig model to [`GraphAgent::builder`] to use another.
//!
//! ```no_run
//! use bonko_agent::GraphAgent;
//! use bonko_graph::Graph;
//! use bonko_tools::{ReadFile, RunJs, WebSearch};
//!
//! # async fn run() -> Result<(), Box<dyn std::error::Error>> {
//! let agent = GraphAgent::grok(Graph::from_path("flow.json")?)?
//!     .tool(ReadFile::new(".")?)
//!     .tool(WebSearch::from_env()?)
//!     .tool(RunJs::new())
//!     .build()?;
//!
//! let run = agent.run("Summarize what this repository does").await?;
//! println!("{}\n(steps: {})", run.answer, run.path.join(" → "));
//! # Ok(())
//! # }
//! ```

pub mod ask_user;
pub mod event;
pub mod hook;
pub mod model;
pub mod next_step;
pub mod prompt;
pub mod reenter;
pub mod retry;
pub mod router;
pub mod session;
pub mod state;

use std::collections::BTreeSet;
use std::sync::Arc;

use bonko_graph::Graph;
use futures::future::BoxFuture;
use rig_agent::AgentBuilder;
use rig_agent::run::PromptError;
use rig_core::DynModel;
use rig_core::operation::Completion;
use rig_core::tool::Tool;

pub use ask_user::{AskUser, Question};

pub use bonko_graph;
pub use event::RunEvent;
pub use hook::StepHook;
pub use model::{DEFAULT_MODEL, default_model};
pub use next_step::NextStep;
pub use prompt::DEFAULT_PREAMBLE;
pub use reenter::ReenterStep;
/// rig's message types, for [`Session::send`] with images.
pub use rig_core::message;
pub use router::{GraphRouter, Route, RouteError, RouteRequest, Routed};
pub use session::{ApproveError, RunItem, RunStream, Session};
pub use state::{RunState, SharedState};

#[cfg(feature = "all-tools")]
pub use bonko_tools;

/// Most model calls in one run unless [`GraphAgentBuilder::max_turns`] says
/// otherwise. A long graph makes several per step (searches, reading pages).
pub const DEFAULT_MAX_TURNS: usize = 150;

/// Name of the tool that moves the run to the next step.
pub const NEXT_STEP: &str = "next_step";

/// Name of the tool that takes a follow-up back into the graph.
pub const REENTER_STEP: &str = "reenter_step";

/// Name of the tool that pauses the run with a question for the user.
pub const ASK_USER: &str = "ask_user";

type AddTool = Arc<dyn Fn(AgentBuilder) -> AgentBuilder + Send + Sync>;

/// Decides from a tool call's JSON arguments whether it needs the user's
/// confirmation (see [`GraphAgentBuilder::needs_confirmation`]).
pub type ConfirmFn = Arc<dyn Fn(&serde_json::Value) -> bool + Send + Sync>;

/// Text read again before every model call and shown to the model after the
/// preamble, such as facts about the user that may change during a run.
/// `None` shows nothing.
pub type ContextFn = Arc<dyn Fn() -> BoxFuture<'static, Option<String>> + Send + Sync>;

/// Why a [`GraphAgent`] could not be built.
#[derive(Debug, thiserror::Error)]
pub enum BuildError {
    /// A step allows a tool that was not registered.
    #[error("step `{step}` allows tool `{tool}`, which is not registered")]
    UnknownTool {
        /// The step.
        step: String,
        /// The unregistered tool.
        tool: String,
    },
    /// Two tools share a name, or a tool is named `next_step`,
    /// `reenter_step` or `ask_user`.
    #[error(
        "tool name `{0}` is used twice (`next_step`, `reenter_step` and `ask_user` are reserved)"
    )]
    DuplicateTool(String),
}

/// Why a run failed.
#[derive(Debug, thiserror::Error)]
pub enum RunError {
    /// The model or the agent loop failed, or the hook stopped the run (for
    /// example when a step exceeded its `max_turns`).
    #[error(transparent)]
    Prompt(#[from] PromptError),
    /// The run ended before reaching a final step.
    #[error("the run ended at step `{step}`, which is not a final step")]
    Unfinished {
        /// Where the run stopped.
        step: String,
        /// The steps visited.
        path: Vec<String>,
        /// The model's last answer.
        answer: String,
    },
}

/// A finished or paused run.
#[derive(Debug, Clone)]
pub struct RunOutput {
    /// The model's final answer, given at a final step. For a paused run,
    /// the question (as in [`question`](Self::question)).
    pub answer: String,
    /// Set when the run paused with `ask_user` instead of finishing: the
    /// question for the user. The session's next message is taken as the
    /// answer and continues the run at the step in `path`'s last entry; for
    /// a confirmation, [`Session::approve`] sends an approving one.
    pub question: Option<Question>,
    /// Every step visited, in order, from the start step to the final one
    /// (or, for a paused run, to the step that asked).
    /// In a [`Session`] it includes the steps of earlier runs.
    pub path: Vec<String>,
    /// For a follow-up: the step the model went back to, or `None` when it
    /// answered from the conversation. `None` for a first run.
    pub reentered: Option<String>,
    /// The full rig response: transcript, usage, per-call details. A paused
    /// run's response holds its transcript and answer but no usage.
    pub response: rig_agent::run::PromptResponse,
}

/// Builds a [`GraphAgent`].
pub struct GraphAgentBuilder {
    model: DynModel<Completion>,
    graph: Graph,
    preamble: String,
    tools: Vec<AddTool>,
    tool_names: Vec<String>,
    /// Tools offered at every step, whatever the step's `tools` say.
    global_tools: Vec<String>,
    context: Option<ContextFn>,
    /// Tools whose calls need the user's approval, and which calls.
    confirm: Vec<(String, ConfirmFn)>,
    max_turns: usize,
}

impl GraphAgentBuilder {
    /// System prompt placed before the current-step section. Defaults to
    /// [`DEFAULT_PREAMBLE`]; replacing it drops that text, so say in yours how
    /// steps and `next_step` work.
    pub fn preamble(mut self, preamble: impl Into<String>) -> Self {
        self.preamble = preamble.into();
        self
    }

    /// Add text after the default preamble, such as the agent's role.
    pub fn append_preamble(mut self, text: impl AsRef<str>) -> Self {
        self.preamble = format!("{}\n\n{}", self.preamble.trim_end(), text.as_ref());
        self
    }

    /// Register a tool. Steps refer to it by its `NAME`. The tool is cloned
    /// into each run.
    pub fn tool<T: Tool + Clone + 'static>(mut self, tool: T) -> Self {
        self.tool_names.push(T::NAME.to_owned());
        self.tools
            .push(Arc::new(move |b: AgentBuilder| b.tool(tool.clone())));
        self
    }

    /// Register a tool that is offered at every step, whatever the step's
    /// `tools` list says, and while a follow-up decides whether to re-enter
    /// the graph. For tools that are not part of the task's steps, such as
    /// saving facts about the user.
    pub fn global_tool<T: Tool + Clone + 'static>(mut self, tool: T) -> Self {
        self.global_tools.push(T::NAME.to_owned());
        self.tool(tool)
    }

    /// Text shown to the model after the preamble, read again before every
    /// model call (see [`ContextFn`]).
    pub fn context<F>(mut self, context: F) -> Self
    where
        F: Fn() -> BoxFuture<'static, Option<String>> + Send + Sync + 'static,
    {
        self.context = Some(Arc::new(context));
        self
    }

    /// Let calls of the tool `name` for which `when` (given the call's JSON
    /// arguments) is true run only after the user approved a confirmation
    /// (an `ask_user` with `confirm`, answered with [`Session::approve`]) at
    /// the current step. Other calls are refused, and the model is told to
    /// ask first. Moving to another step ends the approval.
    ///
    /// ```ignore
    /// builder.needs_confirmation("browser", Browser::changes_page)
    /// ```
    pub fn needs_confirmation<F>(mut self, name: &str, when: F) -> Self
    where
        F: Fn(&serde_json::Value) -> bool + Send + Sync + 'static,
    {
        self.confirm.push((name.to_owned(), Arc::new(when)));
        self
    }

    /// Most model calls in one run, across all steps. Default
    /// [`DEFAULT_MAX_TURNS`]. A run that reaches it keeps its work in a
    /// [`Session`], and the next message continues it.
    pub fn max_turns(mut self, max_turns: usize) -> Self {
        self.max_turns = max_turns;
        self
    }

    /// Check the tools against the graph and build the agent.
    pub fn build(self) -> Result<GraphAgent, BuildError> {
        let mut seen = BTreeSet::from([NEXT_STEP, REENTER_STEP, ASK_USER]);
        for name in &self.tool_names {
            if !seen.insert(name.as_str()) {
                return Err(BuildError::DuplicateTool(name.clone()));
            }
        }
        for (id, step) in self.graph.steps() {
            for tool in step.tools.iter().flatten() {
                if !self.tool_names.contains(tool) {
                    return Err(BuildError::UnknownTool {
                        step: id.clone(),
                        tool: tool.clone(),
                    });
                }
            }
        }
        Ok(GraphAgent {
            inner: Arc::new(self),
        })
    }
}

/// An agent that walks a step graph. Cheap to clone; runs are independent,
/// so one agent can serve several runs at once.
#[derive(Clone)]
pub struct GraphAgent {
    inner: Arc<GraphAgentBuilder>,
}

impl GraphAgent {
    /// Start building an agent for `graph` on the default model: Grok
    /// ([`DEFAULT_MODEL`], or the id in `BONKO_MODEL`), keyed from `XAI_API_KEY`.
    pub fn grok(graph: Graph) -> Result<GraphAgentBuilder, rig_core::client::env::EnvError> {
        Ok(Self::builder(default_model()?, graph))
    }

    /// Start building an agent for `graph` on `model`.
    pub fn builder(model: impl Into<DynModel<Completion>>, graph: Graph) -> GraphAgentBuilder {
        GraphAgentBuilder {
            model: model.into(),
            graph,
            preamble: DEFAULT_PREAMBLE.to_owned(),
            tools: Vec::new(),
            tool_names: Vec::new(),
            global_tools: Vec::new(),
            context: None,
            confirm: Vec::new(),
            max_turns: DEFAULT_MAX_TURNS,
        }
    }

    /// The graph this agent walks.
    pub fn graph(&self) -> &Graph {
        &self.inner.graph
    }

    /// Run the graph from its start step with `prompt` as the task. A run
    /// that pauses with a question returns it in [`RunOutput::question`];
    /// use a [`Session`] to answer it.
    pub async fn run(
        &self,
        prompt: impl Into<rig_core::message::Message>,
    ) -> Result<RunOutput, RunError> {
        self.session().send(prompt).finish().await
    }

    /// A new conversation: its first message walks the graph from the start
    /// step, later ones answer a pending question or are follow-ups (see
    /// [`Session`]).
    pub fn session(&self) -> Session {
        Session::new(self.clone())
    }

    /// The rig agent for one run over `state`, with every tool registered.
    fn rig_agent(&self, state: SharedState) -> rig_agent::Agent {
        let cfg = &self.inner;
        let mut builder = AgentBuilder::new(cfg.model.clone()).preamble(cfg.preamble.clone());
        for add in &cfg.tools {
            builder = add(builder);
        }
        builder
            .tool(NextStep::new(state.clone()))
            .tool(ReenterStep::new(state.clone()))
            .tool(AskUser::new(state))
            .build()
    }
}

#[cfg(test)]
mod tests;
