//! The default model: Grok, through xAI's API.

use rig_core::DynModel;
use rig_core::client::env::EnvError;
use rig_core::operation::Completion;
use rig_core::providers::xai;

use crate::retry::{RetryPolicy, with_retries};

/// The Grok model used when none is chosen. rig's own `xai` constants stop
/// at `grok-4-0709`, so the id is spelled out here.
pub const DEFAULT_MODEL: &str = "grok-4.7";

/// Environment variable that overrides [`DEFAULT_MODEL`].
pub const MODEL_ENV: &str = "BONKO_MODEL";

/// Grok `model` on xAI, keyed from `XAI_API_KEY` (and `XAI_BASE_URL` if set).
/// Calls that fail before the reply starts are retried ([`RetryPolicy`]).
pub fn grok(model: impl Into<String>) -> Result<DynModel<Completion>, EnvError> {
    let model = xai::from_env()?.completion(model);
    Ok(with_retries(model, RetryPolicy::default()).into())
}

/// The default model: Grok [`DEFAULT_MODEL`], or the id in `BONKO_MODEL`.
pub fn default_model() -> Result<DynModel<Completion>, EnvError> {
    let id = std::env::var(MODEL_ENV).unwrap_or_else(|_| DEFAULT_MODEL.to_owned());
    grok(id)
}
