//! The `next_step` tool: move the run to one of the current step's next steps.

use bonko_graph::TransitionError;
use rig_core::tool::{Tool, ToolContext, ToolErrorKind, ToolExecutionError};
use serde::Deserialize;
use serde_json::json;

use crate::state::SharedState;
use crate::{NEXT_STEP, prompt};

/// Moves the run's shared [`Walk`](bonko_graph::Walk) along one edge. A refused move leaves the walk
/// where it was and tells the model which ids are valid.
#[derive(Clone)]
pub struct NextStep {
    state: SharedState,
}

impl NextStep {
    /// The tool over `state`, shared with the run's hook.
    pub fn new(state: SharedState) -> Self {
        Self { state }
    }
}

/// Arguments of `next_step`.
#[derive(Debug, Deserialize)]
pub struct NextStepArgs {
    /// Id of the step to move to.
    pub to: String,
    /// Why the step's condition is met. Kept in traces; not checked.
    #[serde(default)]
    pub reason: Option<String>,
}

/// Why `next_step` refused.
#[derive(Debug, thiserror::Error)]
pub enum NextStepError {
    /// The move is not an edge of the graph.
    #[error(transparent)]
    Transition(#[from] TransitionError),
    /// Another thread panicked while holding the walk.
    #[error("run state is unavailable")]
    Poisoned,
}

impl Tool for NextStep {
    const NAME: &'static str = NEXT_STEP;
    type Args = NextStepArgs;
    type Output = String;
    type Error = ToolExecutionError;

    fn description(&self) -> String {
        "Move to the next step of the task once the condition for that step is met. `to` must be \
         one of the ids listed under `Next steps` for the current step. Returns the new step's \
         instructions."
            .to_owned()
    }

    fn parameters(&self) -> serde_json::Value {
        json!({
            "type": "object",
            "properties": {
                "to": { "type": "string", "description": "Id of the next step." },
                "reason": { "type": "string", "description": "Briefly, why its condition is met." }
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

impl From<NextStepError> for ToolExecutionError {
    fn from(e: NextStepError) -> Self {
        let kind = match e {
            NextStepError::Transition(_) => ToolErrorKind::InvalidArgs,
            NextStepError::Poisoned => ToolErrorKind::Other,
        };
        ToolExecutionError::new(kind, e.to_string())
    }
}

impl NextStep {
    /// Move to `to`, returning the new step's prompt section.
    pub fn go(&self, to: &str) -> Result<String, NextStepError> {
        let mut state = self.state.lock().map_err(|_| NextStepError::Poisoned)?;
        state.walk.advance(to)?;
        state.answering = None;
        Ok(format!(
            "Moved to step `{to}`.\n\n{}",
            prompt::render_step(&state.walk)
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::RunState;
    use bonko_graph::Graph;
    use std::sync::{Arc, Mutex};

    fn tool() -> (NextStep, SharedState) {
        let g = Graph::from_json(
            r#"{ "start": "a", "steps": {
                "a": { "title": "A", "instructions": "x", "next": [{ "to": "b", "when": "done" }] },
                "b": { "title": "B", "instructions": "Finish up." } } }"#,
        )
        .unwrap();
        let state = Arc::new(Mutex::new(RunState::walking(g.walk())));
        (NextStep::new(state.clone()), state)
    }

    async fn go(t: &NextStep, to: &str) -> Result<String, ToolExecutionError> {
        t.call(
            &mut ToolContext::default(),
            NextStepArgs {
                to: to.into(),
                reason: None,
            },
        )
        .await
    }

    #[tokio::test]
    async fn moves_and_returns_new_instructions() {
        let (t, walk) = tool();
        let out = go(&t, "b").await.unwrap();
        assert!(out.contains("Finish up."));
        assert_eq!(walk.lock().unwrap().walk.current_id(), "b");
    }

    #[tokio::test]
    async fn refuses_with_valid_ids() {
        let (t, walk) = tool();
        let err = go(&t, "zzz").await.unwrap_err().to_string();
        assert!(err.contains("Valid next steps: b"), "{err}");
        assert_eq!(walk.lock().unwrap().walk.current_id(), "a");
    }
}
