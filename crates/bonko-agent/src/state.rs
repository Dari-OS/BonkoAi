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
}

impl RunState {
    /// A run that walks `walk` from where it stands.
    pub fn walking(walk: Walk) -> Self {
        Self {
            walk,
            resting: false,
            reentered: None,
        }
    }

    /// A follow-up resting at the final step `walk` stands on.
    pub fn resting(walk: Walk) -> Self {
        Self {
            walk,
            resting: true,
            reentered: None,
        }
    }

    /// Whether the run may end here: a follow-up that never re-entered, or
    /// any final step.
    pub fn can_finish(&self) -> bool {
        self.resting || self.walk.current().is_terminal()
    }
}

/// [`RunState`] behind the lock its hook and tools share.
pub type SharedState = Arc<Mutex<RunState>>;

/// Lock `state`. A poisoned lock still holds a usable walk: the guarded data
/// is only ever replaced whole, so it is taken over.
pub(crate) fn lock(state: &SharedState) -> MutexGuard<'_, RunState> {
    state.lock().unwrap_or_else(|p| p.into_inner())
}
