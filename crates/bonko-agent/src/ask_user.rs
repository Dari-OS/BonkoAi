//! The `ask_user` tool: pause the run with a question for the user.

use rig_core::tool::{Tool, ToolContext, ToolErrorKind, ToolExecutionError};
use serde::Deserialize;
use serde_json::json;

use crate::state::{SharedState, lock};
use crate::{ASK_USER, REENTER_STEP};

/// Pauses the run at the current step with a question. The run ends right
/// after the call, as a [`RunOutput`](crate::RunOutput) whose `question` is
/// set; the session's next message is the user's answer, and the run that
/// takes it continues at the same step.
#[derive(Clone)]
pub struct AskUser {
    state: SharedState,
}

impl AskUser {
    /// The tool over `state`, shared with the run's hook.
    pub fn new(state: SharedState) -> Self {
        Self { state }
    }

    /// Record `question`, so the run pauses before its next model call.
    pub fn ask(&self, question: &str) -> Result<String, AskError> {
        self.ask_with_documents(question, Vec::new())
    }

    /// Record `question` and optional requested document names, so the run
    /// pauses before its next model call.
    pub fn ask_with_documents(
        &self,
        question: &str,
        documents: Vec<String>,
    ) -> Result<String, AskError> {
        let question = question.trim();
        if question.is_empty() {
            return Err(AskError::Empty);
        }
        let docs: Vec<String> = documents
            .into_iter()
            .map(|d| d.trim().to_owned())
            .filter(|d| !d.is_empty())
            .collect();
        let mut state = lock(&self.state);
        if state.resting {
            return Err(AskError::Resting);
        }
        if state.walk.current().is_terminal() {
            return Err(AskError::Final);
        }
        if state.asked.is_some() {
            return Err(AskError::AlreadyAsked);
        }
        state.asked = Some(question.to_owned());
        state.asked_documents = docs;
        Ok(
            "The question goes to the user and the run pauses now. Their answer arrives as the \
            next user message; you continue at this step then. Do nothing more in this turn."
                .to_owned(),
        )
    }
}

/// Arguments of `ask_user`.
#[derive(Debug, Deserialize)]
pub struct AskArgs {
    /// The question, written to the user. Several related questions may go
    /// in one, as a short list.
    pub question: String,
    /// Optional list of document or file names the user should upload with
    /// their answer.
    #[serde(default)]
    pub documents: Vec<String>,
}

/// Why `ask_user` refused.
#[derive(Debug, thiserror::Error)]
pub enum AskError {
    /// The question is blank.
    #[error("the question is empty")]
    Empty,
    /// The run already asked a question; it pauses after this turn.
    #[error("a question is already pending; ask everything you need in one question")]
    AlreadyAsked,
    /// A final step gives the answer; questions belong to earlier steps.
    #[error("this is a final step: give your answer, and list open questions in it")]
    Final,
    /// A follow-up resting at the final step answers directly instead.
    #[error(
        "answer the follow-up directly as text, or call `{REENTER_STEP}` first; `ask_user` works inside the steps"
    )]
    Resting,
}

impl From<AskError> for ToolExecutionError {
    fn from(e: AskError) -> Self {
        ToolExecutionError::new(ToolErrorKind::InvalidArgs, e.to_string())
    }
}

impl Tool for AskUser {
    const NAME: &'static str = ASK_USER;
    type Args = AskArgs;
    type Output = String;
    type Error = ToolExecutionError;

    fn description(&self) -> String {
        "Ask the user something only they can answer (a fact about them, a choice, a document to \
         upload) when the current step cannot go on without it. The run pauses after this call \
         and continues at the same step with their answer. Put everything you need into one \
         question, and don't ask for what the conversation already says."
            .to_owned()
    }

    fn parameters(&self) -> serde_json::Value {
        json!({
            "type": "object",
            "properties": {
                "question": {
                    "type": "string",
                    "description": "The question for the user, in their language."
                },
                "documents": {
                    "type": "array",
                    "items": { "type": "string" },
                    "description": "Optional list of document/file names the user should upload with their answer (e.g. 'Gewerbeschein (PDF oder Foto)', 'Kontoauszug 2026 (CSV)'). Omit if no file upload is needed."
                }
            },
            "required": ["question"]
        })
    }

    async fn call(
        &self,
        _ctx: &mut ToolContext,
        args: Self::Args,
    ) -> Result<String, ToolExecutionError> {
        Ok(self.ask_with_documents(&args.question, args.documents)?)
    }
}
