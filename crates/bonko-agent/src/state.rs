//! State one run shares between its hook and its step tools.

use std::sync::{Arc, Mutex, MutexGuard};

use bonko_graph::Walk;

/// Where a run is in the graph, and whether it is answering a follow-up.
#[derive(Debug, Clone)]
pub struct RunState {
    /// Position in the graph and the steps visited.
    pub walk: Walk,
    /// The run is a follow-up still resting at the earlier final step: the
    /// model may answer from context or call `reenter_step`.
    pub resting: bool,
    /// The step a follow-up re-entered the graph at, if it did.
    pub reentered: Option<String>,
    /// The question this run asked with `ask_user`; once set, the run
    /// pauses before its next model call.
    pub asked: Option<String>,
    /// The question an earlier run paused on and the step it was asked at:
    /// this run's prompt is the user's answer.
    pub answering: Option<(String, String)>,
    /// Why an earlier run stopped before its step was done, and that step:
    /// this run continues the work there.
    pub resumed: Option<(String, String)>,
}

impl RunState {
    /// A run that walks `walk` from where it stands.
    pub fn walking(walk: Walk) -> Self {
        Self {
            walk,
            resting: false,
            reentered: None,
            asked: None,
            answering: None,
            resumed: None,
        }
    }

    /// A follow-up resting at the final step `walk` stands on.
    pub fn resting(walk: Walk) -> Self {
        Self {
            resting: true,
            ..Self::walking(walk)
        }
    }

    /// A run whose prompt answers `question`, asked at the step `walk`
    /// stands on, which it continues from.
    pub fn answering(walk: Walk, question: String) -> Self {
        let step = walk.current_id().to_owned();
        Self {
            answering: Some((step, question)),
            ..Self::walking(walk)
        }
    }

    /// A run that continues the step `walk` stands on, where an earlier run
    /// stopped for `reason` before the step was done.
    pub fn resuming(walk: Walk, reason: String) -> Self {
        let step = walk.current_id().to_owned();
        Self {
            resumed: Some((step, reason)),
            ..Self::walking(walk)
        }
    }

    /// Whether the run may end here: a follow-up that never re-entered, or
    /// any final step.
    pub fn can_finish(&self) -> bool {
        self.resting || self.walk.current().is_terminal()
    }

    /// The question being answered, while the run is still at the step that
    /// asked it.
    pub fn open_answer(&self) -> Option<&str> {
        self.answering
            .as_ref()
            .filter(|(step, _)| step == self.walk.current_id())
            .map(|(_, question)| question.as_str())
    }
}

impl RunState {
    /// Why the earlier run stopped, while this run is still at the step it
    /// stopped at.
    pub fn open_resume(&self) -> Option<&str> {
        self.resumed
            .as_ref()
            .filter(|(step, _)| step == self.walk.current_id())
            .map(|(_, reason)| reason.as_str())
    }
}

/// [`RunState`] behind the lock its hook and tools share.
pub type SharedState = Arc<Mutex<RunState>>;

/// Lock `state`. A poisoned lock still holds a usable walk: the guarded data
/// is only ever replaced whole, so it is taken over.
pub(crate) fn lock(state: &SharedState) -> MutexGuard<'_, RunState> {
    state.lock().unwrap_or_else(|p| p.into_inner())
}
