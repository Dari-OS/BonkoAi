//! A rig agent that walks a JSON-defined step graph.
//!
//! Every model call sees its current step: what to do there, which tools it
//! may use, and which steps may follow with the condition for each. The model
//! moves on by calling the `next_step` tool; the run ends when the model
//! answers at a final step.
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
//!     .tool(WebSearch::brave_from_env()?)
//!     .tool(RunJs::new())
//!     .build()?;
//!
//! let run = agent.run("Summarize what this repository does").await?;
//! println!("{}\n(steps: {})", run.answer, run.path.join(" → "));
//! # Ok(())
//! # }
//! ```

pub mod hook;
pub mod model;
pub mod next_step;
pub mod prompt;

use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};

use bonko_graph::Graph;
use rig_agent::AgentBuilder;
use rig_agent::run::PromptError;
use rig_core::DynModel;
use rig_core::operation::Completion;
use rig_core::tool::Tool;

pub use bonko_graph;
pub use hook::StepHook;
pub use model::{DEFAULT_MODEL, default_model};
pub use next_step::NextStep;
pub use prompt::DEFAULT_PREAMBLE;

#[cfg(feature = "all-tools")]
pub use bonko_tools;

/// Name of the tool that moves the run to the next step.
pub const NEXT_STEP: &str = "next_step";

type AddTool = Arc<dyn Fn(AgentBuilder) -> AgentBuilder + Send + Sync>;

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
    /// Two tools share a name, or a tool is named `next_step`.
    #[error("tool name `{0}` is used twice (`next_step` is reserved)")]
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

/// A finished run.
#[derive(Debug, Clone)]
pub struct RunOutput {
    /// The model's final answer, given at a final step.
    pub answer: String,
    /// Every step visited, in order, from the start step to the final one.
    pub path: Vec<String>,
    /// The full rig response: transcript, usage, per-call details.
    pub response: rig_agent::run::PromptResponse,
}

/// Builds a [`GraphAgent`].
pub struct GraphAgentBuilder {
    model: DynModel<Completion>,
    graph: Graph,
    preamble: String,
    tools: Vec<AddTool>,
    tool_names: Vec<String>,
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

    /// Most model calls in one run, across all steps. Default 50.
    pub fn max_turns(mut self, max_turns: usize) -> Self {
        self.max_turns = max_turns;
        self
    }

    /// Check the tools against the graph and build the agent.
    pub fn build(self) -> Result<GraphAgent, BuildError> {
        let mut seen = BTreeSet::from([NEXT_STEP]);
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
            max_turns: 50,
        }
    }

    /// The graph this agent walks.
    pub fn graph(&self) -> &Graph {
        &self.inner.graph
    }

    /// Run the graph from its start step with `prompt` as the task.
    pub async fn run(&self, prompt: impl Into<String>) -> Result<RunOutput, RunError> {
        let cfg = &self.inner;
        let walk = Arc::new(Mutex::new(cfg.graph.walk()));

        let mut builder = AgentBuilder::new(cfg.model.clone()).preamble(cfg.preamble.clone());
        for add in &cfg.tools {
            builder = add(builder);
        }
        let agent = builder.tool(NextStep::new(walk.clone())).build();
        let hook = StepHook::new(walk.clone(), cfg.preamble.clone(), cfg.tool_names.clone());

        let prompt: String = prompt.into();
        let response = agent
            .prompt(prompt)
            .max_turns(cfg.max_turns)
            .add_hook(hook)
            .await?;

        let (step, path, done) = {
            let w = walk.lock().unwrap_or_else(|p| p.into_inner());
            (
                w.current_id().to_owned(),
                w.path().to_vec(),
                w.current().is_terminal(),
            )
        };
        let answer = response.output();
        if !done {
            return Err(RunError::Unfinished { step, path, answer });
        }
        Ok(RunOutput {
            answer,
            path,
            response,
        })
    }
}

#[cfg(test)]
mod tests;
