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
///
/// A question with `confirm` asks the user to approve what it lists. Only
/// [`Session::approve`](crate::Session::approve) approves it, never the
/// model; tool calls that need confirmation (see
/// [`GraphAgentBuilder::needs_confirmation`](crate::GraphAgentBuilder::needs_confirmation))
/// run only after that, and only at the step that asked.
#[derive(Clone)]
pub struct AskUser {
    state: SharedState,
}

impl AskUser {
    /// The tool over `state`, shared with the run's hook.
    pub fn new(state: SharedState) -> Self {
        Self { state }
    }

    /// Record `question`, so the run pauses before its next model call. With
    /// `confirm`, it asks for approval and drops any approval held so far.
    pub fn ask(&self, question: &str, confirm: bool) -> Result<String, AskError> {
        self.ask_with_documents(question, confirm, Vec::new())
    }

    /// Record `question` and optional requested document names, so the run
    /// pauses before its next model call. With `confirm`, it asks for approval
    /// and drops any approval held so far.
    pub fn ask_with_documents(
        &self,
        question: &str,
        confirm: bool,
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
        state.asked = Some(Question {
            text: question.to_owned(),
            confirm,
            documents: docs,
        });
        if confirm {
            state.approved = None;
        }
        Ok(
            "The question goes to the user and the run pauses now. Their answer arrives as the \
            next user message; you continue at this step then. Do nothing more in this turn."
                .to_owned(),
        )
    }
}

/// A question a run paused on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Question {
    /// The question, as the model wrote it.
    pub text: String,
    /// The user is asked to approve what it lists: a client should offer to
    /// approve (with [`Session::approve`](crate::Session::approve)) or to
    /// answer in words, which declines.
    pub confirm: bool,
    /// Optional document/file labels requested alongside this question.
    pub documents: Vec<String>,
}

/// Arguments of `ask_user`.
#[derive(Debug, Deserialize)]
pub struct AskArgs {
    /// The question, written to the user. Several related questions may go
    /// in one, as a short list.
    pub question: String,
    /// Ask the user to approve what the question lists.
    #[serde(default)]
    pub confirm: bool,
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
        "Ask the user something only they can answer (a fact, a choice, or a document to upload) \
         when the current step cannot go on without it. By default, prefer asking ONE simple, \
         focused question at a time step by step (1–2 short sentences) rather than an all-at-once \
         questionnaire; the run pauses after each call and continues at the same step with their \
         answer so you can ask the next question afterward. You may still ask a few closely \
         related questions together or give longer, detailed advice/context whenever the user \
         needs it or asks for more detail, and don't ask for what the conversation already says. \
         Set `confirm` to ask them to approve an action first (such as entering values into a \
         website's form): list exactly what you will do and with which values. Only their explicit \
         approval permits it, at this step."
            .to_owned()
    }

    fn parameters(&self) -> serde_json::Value {
        json!({
            "type": "object",
            "properties": {
                "question": {
                    "type": "string",
                    "description": "The question for the user, in their language. By default ask one simple question at a time; longer detailed guidance or multiple related questions are still allowed when the user needs or asks for more detail."
                },
                "confirm": {
                    "type": "boolean",
                    "description": "Ask the user to approve what the question lists."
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
        Ok(self.ask_with_documents(&args.question, args.confirm, args.documents)?)
    }
}
