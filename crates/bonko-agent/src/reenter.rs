//! The `reenter_step` tool: take a follow-up back into the graph.

use bonko_graph::TransitionError;
use rig_core::tool::{Tool, ToolContext, ToolErrorKind, ToolExecutionError};
use serde::Deserialize;
use serde_json::json;

use crate::state::{SharedState, lock};
use crate::{NEXT_STEP, REENTER_STEP, prompt};

/// Moves a resting follow-up to any step of the graph. From there the run
/// walks the graph as usual, with `next_step`, until a final step.
#[derive(Clone)]
pub struct ReenterStep {
    state: SharedState,
}

impl ReenterStep {
    /// The tool over `state`, shared with the run's hook.
    pub fn new(state: SharedState) -> Self {
        Self { state }
    }

    /// Re-enter at `to`, returning the step's prompt section.
    pub fn go(&self, to: &str) -> Result<String, ReenterError> {
        let mut state = lock(&self.state);
        if !state.resting {
            return Err(ReenterError::NotResting);
        }
        state.walk.reenter(to)?;
        state.resting = false;
        state.reentered = Some(to.to_owned());
        state.moved();
        Ok(format!(
            "Re-entered the task at step `{to}`.\n\n{}",
            prompt::render_step(&state.walk)
        ))
    }
}

/// Arguments of `reenter_step`.
#[derive(Debug, Deserialize)]
pub struct ReenterArgs {
    /// Id of the step to redo the task from.
    pub to: String,
    /// Why the follow-up needs this step redone. Kept in traces; not checked.
    #[serde(default)]
    pub reason: Option<String>,
}

/// Why `reenter_step` refused.
#[derive(Debug, thiserror::Error)]
pub enum ReenterError {
    /// `to` is not a step of the graph.
    #[error(transparent)]
    Transition(#[from] TransitionError),
    /// The run already re-entered, or is not a follow-up.
    #[error("`{REENTER_STEP}` is only for answering a follow-up; use `{NEXT_STEP}` to move on")]
    NotResting,
}

impl From<ReenterError> for ToolExecutionError {
    fn from(e: ReenterError) -> Self {
        ToolExecutionError::new(ToolErrorKind::InvalidArgs, e.to_string())
    }
}

impl Tool for ReenterStep {
    const NAME: &'static str = REENTER_STEP;
    type Args = ReenterArgs;
    type Output = String;
    type Error = ToolExecutionError;

    fn description(&self) -> String {
        "Go back into the task's steps to answer a follow-up that needs new work. `to` is the id \
         of the earliest step that has to be redone. Returns that step's instructions."
            .to_owned()
    }

    fn parameters(&self) -> serde_json::Value {
        json!({
            "type": "object",
            "properties": {
                "to": { "type": "string", "description": "Id of the step to redo from." },
                "reason": { "type": "string", "description": "Briefly, why it must be redone." }
            },
            "required": ["to"]
        })
    }

    async fn call(
        &self,
        _ctx: &mut ToolContext,
        args: Self::Args,
    ) -> Result<String, ToolExecutionError> {
        Ok(self.go(&args.to)?)
    }
}
