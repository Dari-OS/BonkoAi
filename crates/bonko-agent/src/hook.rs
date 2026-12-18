//! The run hook that shows the model its current step and narrows its tools.

use rig_agent::agent::{
    AgentHook, CompletionCallAction, CompletionCallEvent, DispatchAction, DispatchEvent,
    HookContext, ModelTurnAction, ModelTurnFinished,
};
use rig_agent::run::patch::RequestPatch;
use rig_core::error::{ErrorKind, ErrorReport};
use rig_core::message::AssistantContent;

use crate::state::SharedState;
use crate::{ASK_USER, ConfirmFn, ContextFn, NEXT_STEP, REENTER_STEP, prompt};

/// Why the hook stops a run that called `ask_user`; the session turns that
/// stop into a paused [`RunOutput`](crate::RunOutput).
pub const PAUSED: &str = "paused for the user's answer";

/// Before every model call: replaces the system prompt with the base
/// preamble plus the current step, advertises only the step's tools (plus
/// `next_step` and `ask_user` unless the step is final), and enforces the
/// step's `max_turns`. Once `ask_user` was called, it stops the run instead,
/// so the run pauses with the question. After every model turn: sends a
/// plain-text answer back with a reminder if the run is not at a final step
/// yet.
///
/// While a follow-up rests at the earlier final step, the system prompt asks
/// the model to answer from context or re-enter the graph, only
/// `reenter_step` is offered, and a plain answer ends the run.
///
/// Global tools are offered at every step and while resting. Context text,
/// if any, is fetched before every call and placed between the preamble and
/// the step section.
///
/// Before every tool call: refuses a call that needs confirmation unless the
/// user approved one at the current step.
pub struct StepHook {
    state: SharedState,
    preamble: String,
    /// Registered tool names, excluding `next_step`, in registration order.
    tools: Vec<String>,
    /// Tools offered whatever the step allows.
    global_tools: Vec<String>,
    context: Option<ContextFn>,
    confirm: Vec<(String, ConfirmFn)>,
}

/// Model calls a step gets past its `max_turns`, with only the tools that
/// end the step, before the run stops.
pub const STEP_GRACE_TURNS: usize = 2;

impl StepHook {
    /// A hook over `state` with `preamble` and the registered `tools`.
    pub fn new(state: SharedState, preamble: String, tools: Vec<String>) -> Self {
        Self {
            state,
            preamble,
            tools,
            global_tools: Vec::new(),
            context: None,
            confirm: Vec::new(),
        }
    }

    /// Tool calls that need the user's approval (see
    /// [`GraphAgentBuilder::needs_confirmation`](crate::GraphAgentBuilder::needs_confirmation)).
    pub fn confirm(mut self, confirm: Vec<(String, ConfirmFn)>) -> Self {
        self.confirm = confirm;
        self
    }

    /// Whether a call of `tool` with `args` (its JSON text) needs approval
    /// that the run does not hold.
    fn refuses(&self, tool: &str, args: &str) -> bool {
        let rules: Vec<&ConfirmFn> = self
            .confirm
            .iter()
            .filter(|(name, _)| name == tool)
            .map(|(_, when)| when)
            .collect();
        if rules.is_empty() {
            return false;
        }
        let args: serde_json::Value = serde_json::from_str(args).unwrap_or_default();
        if !rules.iter().any(|when| when(&args)) {
            return false;
        }
        !self.state.lock().map(|s| s.is_approved()).unwrap_or(false)
    }

    /// Tools to offer at every step, besides the step's own.
    pub fn global_tools(mut self, tools: Vec<String>) -> Self {
        self.global_tools = tools;
        self
    }

    /// Text to fetch before every model call and show after the preamble.
    pub fn context(mut self, context: Option<ContextFn>) -> Self {
        self.context = context;
        self
    }

    /// The preamble, then the context, then `section`.
    fn system(&self, context: Option<&str>, section: &str) -> String {
        let mut out = self.preamble.trim_end().to_owned();
        if let Some(context) = context.map(str::trim).filter(|c| !c.is_empty()) {
            out.push_str("\n\n");
            out.push_str(context);
        }
        out.push_str("\n\n");
        out.push_str(section);
        out
    }

    /// `active` plus the global tools not in it yet.
    fn with_global(&self, mut active: Vec<String>) -> Vec<String> {
        for tool in &self.global_tools {
            if !active.contains(tool) {
                active.push(tool.clone());
            }
        }
        active
    }

    fn turn_patch(&self, context: Option<&str>) -> Result<RequestPatch, String> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "run state is unavailable".to_owned())?;
        if state.asked.is_some() {
            return Err(PAUSED.to_owned());
        }
        if state.resting {
            let system = self.system(context, &prompt::render_followup(&state.walk));
            return Ok(RequestPatch::new()
                .preamble(system)
                .active_tools(self.with_global(vec![REENTER_STEP.to_owned()])));
        }
        let answer = state
            .open_answer()
            .map(prompt::render_answer)
            .or_else(|| state.open_resume().map(prompt::render_resumed));
        let approved = state.is_approved();
        let walk = &mut state.walk;
        let turns = walk.record_turn();
        let step = walk.current();
        // Past a step's `max_turns`, the model gets `STEP_GRACE_TURNS` more
        // calls with only the tools that end the step, then the run stops.
        let over = step.max_turns.filter(|max| turns > *max);
        if let Some(max) = over
            && turns > max + STEP_GRACE_TURNS
        {
            return Err(format!(
                "step `{}` used its {max} model calls without moving on",
                walk.current_id()
            ));
        }
        if let Some(max) = over {
            let active = if step.is_terminal() {
                Vec::new()
            } else {
                vec![NEXT_STEP.to_owned(), ASK_USER.to_owned()]
            };
            let mut system = self.system(context, &prompt::render_step(walk));
            system.push('\n');
            system.push_str(&prompt::render_overrun(max, step.is_terminal()));
            return Ok(RequestPatch::new().preamble(system).active_tools(active));
        }

        let active: Vec<String> = match &step.tools {
            None => self.tools.clone(),
            Some(allowed) => self
                .tools
                .iter()
                .filter(|t| allowed.contains(t))
                .cloned()
                .collect(),
        };
        let mut active = self.with_global(active);
        if !step.is_terminal() {
            active.push(NEXT_STEP.to_owned());
            active.push(ASK_USER.to_owned());
        }
        let mut system = self.system(context, &prompt::render_step(walk));
        if let Some(answer) = answer {
            system.push('\n');
            system.push_str(&answer);
        } else if approved {
            system.push_str(
                "\nThe user approved your confirmation at this step (see the conversation): do \
                 what it listed, and nothing beyond it without a new confirmation.\n",
            );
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
        let context = match &self.context {
            Some(fetch) => fetch().await,
            None => None,
        };
        match self.turn_patch(context.as_deref()) {
            Ok(patch) => CompletionCallAction::patch(patch),
            Err(reason) => CompletionCallAction::Stop(reason),
        }
    }

    async fn on_dispatch(&self, _ctx: &HookContext, event: DispatchEvent<'_>) -> DispatchAction {
        let (Some(tool), Some(args)) = (event.tool_name(), event.tool_args()) else {
            return DispatchAction::proceed();
        };
        if self.refuses(tool, args) {
            return DispatchAction::deny(ErrorReport::new(
                ErrorKind::Denied,
                prompt::render_needs_confirmation(tool),
            ));
        }
        DispatchAction::proceed()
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
