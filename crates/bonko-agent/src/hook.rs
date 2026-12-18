//! The run hook that shows the model its current step and narrows its tools.

use std::sync::{Arc, Mutex};

use bonko_graph::Walk;
use rig_agent::agent::{
    AgentHook, CompletionCallAction, CompletionCallEvent, HookContext, ModelTurnAction,
    ModelTurnFinished,
};
use rig_agent::run::patch::RequestPatch;
use rig_core::message::AssistantContent;

use crate::{NEXT_STEP, prompt};

/// Before every model call: replaces the system prompt with the base
/// preamble plus the current step, advertises only the step's tools (and
/// `next_step` unless the step is final), and enforces the step's
/// `max_turns`. After every model turn: sends a plain-text answer back with
/// a reminder if the run is not at a final step yet.
pub struct StepHook {
    walk: Arc<Mutex<Walk>>,
    preamble: String,
    /// Registered tool names, excluding `next_step`, in registration order.
    tools: Vec<String>,
}

impl StepHook {
    /// A hook over `walk` with `preamble` and the registered `tools`.
    pub fn new(walk: Arc<Mutex<Walk>>, preamble: String, tools: Vec<String>) -> Self {
        Self {
            walk,
            preamble,
            tools,
        }
    }

    fn turn_patch(&self) -> Result<RequestPatch, String> {
        let mut walk = self
            .walk
            .lock()
            .map_err(|_| "run state is unavailable".to_owned())?;
        let turns = walk.record_turn();
        let step = walk.current();
        if let Some(max) = step.max_turns
            && turns > max
        {
            return Err(format!(
                "step `{}` used its {max} model calls without moving on",
                walk.current_id()
            ));
        }

        let mut active: Vec<String> = match &step.tools {
            None => self.tools.clone(),
            Some(allowed) => self
                .tools
                .iter()
                .filter(|t| allowed.contains(t))
                .cloned()
                .collect(),
        };
        if !step.is_terminal() {
            active.push(NEXT_STEP.to_owned());
        }
        let system = format!(
            "{}\n\n{}",
            self.preamble.trim_end(),
            prompt::render_step(&walk)
        );
        Ok(RequestPatch::new().preamble(system).active_tools(active))
    }
}

impl AgentHook for StepHook {
    fn name(&self) -> Option<String> {
        Some("bonko-step-hook".to_owned())
    }

    async fn on_completion_call(
        &self,
        _ctx: &HookContext,
        _event: CompletionCallEvent<'_>,
    ) -> CompletionCallAction {
        match self.turn_patch() {
            Ok(patch) => CompletionCallAction::patch(patch),
            Err(reason) => CompletionCallAction::Stop(reason),
        }
    }

    async fn on_model_turn_finished(
        &self,
        _ctx: &HookContext,
        event: ModelTurnFinished<'_>,
    ) -> ModelTurnAction {
        let called_tool = event
            .content
            .iter()
            .any(|c| matches!(c, AssistantContent::ToolCall(_)));
        if called_tool {
            return ModelTurnAction::continue_run();
        }
        let Ok(walk) = self.walk.lock() else {
            return ModelTurnAction::Stop("run state is unavailable".to_owned());
        };
        if walk.current().is_terminal() {
            return ModelTurnAction::continue_run();
        }
        let ids: Vec<&str> = walk.current().next.iter().map(|t| t.to.as_str()).collect();
        ModelTurnAction::retry_with_feedback(format!(
            "You are at step `{}`, which is not a final step, so the task is not finished. Keep \
             working on it, and call `{NEXT_STEP}` with one of: {} when its condition is met.",
            walk.current_id(),
            ids.join(", ")
        ))
    }
}
