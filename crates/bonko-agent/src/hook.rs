//! The run hook that shows the model its current step and narrows its tools.

use rig_agent::agent::{
    AgentHook, CompletionCallAction, CompletionCallEvent, HookContext, ModelTurnAction,
    ModelTurnFinished,
};
use rig_agent::run::patch::RequestPatch;
use rig_core::message::AssistantContent;

use crate::state::SharedState;
use crate::{ASK_USER, NEXT_STEP, REENTER_STEP, prompt};

/// Why the hook stops a run that called `ask_user`; the session turns that
/// stop into a paused [`RunOutput`](crate::RunOutput).
pub const PAUSED: &str = "paused for the user's answer";

/// Before every model call: replaces the system prompt with the base
/// preamble plus the current step, advertises only the step's tools (plus
/// `next_step` and `ask_user` unless the step is final), and enforces the
/// step's `max_turns`. Once `ask_user` was called, it stops the run instead,
/// so the run pauses with the question. After every model turn: sends a plain-text answer back with
/// a reminder if the run is not at a final step yet.
///
/// While a follow-up rests at the earlier final step, the system prompt asks
/// the model to answer from context or re-enter the graph, only
/// `reenter_step` is offered, and a plain answer ends the run.
pub struct StepHook {
    state: SharedState,
    preamble: String,
    /// Registered tool names, excluding `next_step`, in registration order.
    tools: Vec<String>,
}

impl StepHook {
    /// A hook over `state` with `preamble` and the registered `tools`.
    pub fn new(state: SharedState, preamble: String, tools: Vec<String>) -> Self {
        Self {
            state,
            preamble,
            tools,
        }
    }

    fn turn_patch(&self) -> Result<RequestPatch, String> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "run state is unavailable".to_owned())?;
        if state.asked.is_some() {
            return Err(PAUSED.to_owned());
        }
        if state.resting {
            let system = format!(
                "{}\n\n{}",
                self.preamble.trim_end(),
                prompt::render_followup(&state.walk)
            );
            return Ok(RequestPatch::new()
                .preamble(system)
                .active_tools(vec![REENTER_STEP.to_owned()]));
        }
        let answer = state.open_answer().map(prompt::render_answer);
        let walk = &mut state.walk;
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
            active.push(ASK_USER.to_owned());
        }
        let mut system = format!(
            "{}\n\n{}",
            self.preamble.trim_end(),
            prompt::render_step(walk)
        );
        if let Some(answer) = answer {
            system.push('\n');
            system.push_str(&answer);
        }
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
        let Ok(state) = self.state.lock() else {
            return ModelTurnAction::Stop("run state is unavailable".to_owned());
        };
        if state.can_finish() {
            return ModelTurnAction::continue_run();
        }
        let walk = &state.walk;
        let ids: Vec<&str> = walk.current().next.iter().map(|t| t.to.as_str()).collect();
        ModelTurnAction::retry_with_feedback(format!(
            "You are at step `{}`, which is not a final step, so the task is not finished. Keep \
             working on it, and call `{NEXT_STEP}` with one of: {} when its condition is met. If \
             you need something only the user can tell you, call `{ASK_USER}` instead of \
             answering.",
            walk.current_id(),
            ids.join(", ")
        ))
    }
}
