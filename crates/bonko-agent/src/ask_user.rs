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
        if !confirm && looks_like_bundled_questions(question) {
            return Err(AskError::TooManyQuestions);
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
    /// The model bundled multiple separate questions instead of asking step by step.
    #[error(
        "too many questions in one `ask_user` call: ask ONLY the first single missing question now \
         (1–2 short sentences, no numbered multi-question list; use (a), (b), (c) if offering \
         choices); you will ask the next question after the user answers"
    )]
    TooManyQuestions,
    /// The run already asked a question; it pauses after this turn.
    #[error("a question is already pending; wait for the user's answer before asking more")]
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
        "Ask the user ONE short, focused question (a single fact, choice, or document to upload) \
         when the current step cannot go on without it. The run pauses after this call and \
         continues at the same step with their answer, so you can ask the next question in the \
         next turn. Never bundle multiple questions or numbered questionnaires into one call; \
         keep it to 1–2 short sentences, and don't ask for what the conversation already says. Set \
         `confirm` to ask them to approve an action first (such as entering values into a \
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
                    "description": "One single, short question for the user in their language (no bundled multi-question list unless confirm is true)."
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

fn line_without_urls(line: &str) -> String {
    line.split_whitespace()
        .filter(|tok| !tok.starts_with("http://") && !tok.starts_with("https://"))
        .collect::<Vec<_>>()
        .join(" ")
}

fn starts_with_numbered_item(trimmed: &str) -> bool {
    let digits = trimmed
        .as_bytes()
        .iter()
        .take_while(|b| b.is_ascii_digit())
        .count();
    if digits == 0 {
        return false;
    }
    let rest = &trimmed[digits..];
    let Some(delim) = rest.as_bytes().first() else {
        return false;
    };
    if *delim != b'.' && *delim != b')' {
        return false;
    }
    rest[1..]
        .chars()
        .next()
        .is_some_and(|c| c.is_whitespace())
}

fn looks_like_bundled_questions(text: &str) -> bool {
    let mut numbered_lines = 0usize;
    let mut numbered_question_lines = 0usize;
    let mut question_lines = 0usize;

    for raw_line in text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let cleaned = line_without_urls(trimmed);
        let has_q = cleaned.contains('?');
        if has_q {
            question_lines += 1;
        }
        if starts_with_numbered_item(trimmed) {
            numbered_lines += 1;
            if has_q {
                numbered_question_lines += 1;
            }
        }
    }

    numbered_lines >= 3
        || (numbered_lines >= 2 && numbered_question_lines >= 2)
        || question_lines >= 3
}
