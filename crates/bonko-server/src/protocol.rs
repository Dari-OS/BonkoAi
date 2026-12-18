//! The WebSocket protocol: JSON text frames tagged by `type`.

use bonko_agent::bonko_graph::GraphSpec;
use bonko_agent::{RunError, RunEvent, RunOutput};
use rig_agent::run::PromptError;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::company::CompanyProfile;

/// Protocol version sent in `ready`.
pub const PROTOCOL_VERSION: u32 = 5;

/// A frame from the client.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum ClientMsg {
    /// Open a conversation, replacing any open one: on graph `graph`, or,
    /// without one, in auto mode, where the server picks the graph for each
    /// new question (and opens the company-founding graph at once for a user
    /// with no company saved).
    Start {
        /// A graph id from `GET /graphs`; omit for auto mode.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        graph: Option<String>,
    },
    /// The first task, the answer to a paused run's question, or a
    /// follow-up once a run finished.
    Message {
        /// The user's text.
        text: String,
        /// Ids from `POST /documents` whose text goes with this message.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        documents: Vec<String>,
        /// Approve the confirmation the last run paused on (a `run_paused`
        /// with `confirm`). Only the user's explicit approval may set it.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        approve: bool,
    },
    /// Stop the run in progress. (A struct variant, so unknown fields are refused.)
    Cancel {},
}

/// A frame from the server, other than a run's progress events (see
/// [`event_frame`]).
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMsg {
    /// A conversation is open: on `graph`, or in auto mode still without
    /// one (`graph` and `spec` are `null` until a `graph_chosen`).
    Ready {
        /// The graph's id.
        graph: Option<String>,
        /// The graph as written, for drawing it.
        spec: Option<GraphSpec>,
        /// Whether the server picks the graph for each new question.
        auto: bool,
        /// [`PROTOCOL_VERSION`].
        protocol: u32,
        /// What is saved about the user's company; every field `null` if
        /// nothing is.
        company: CompanyProfile,
    },
    /// Auto mode: run `run` opened graph `graph` for the user's message and
    /// walks it from its start step. Any earlier conversation is closed.
    GraphChosen {
        /// The run.
        run: u64,
        /// The graph's id.
        graph: String,
        /// The graph's title.
        title: String,
        /// The graph as written, for drawing it.
        spec: GraphSpec,
        /// One sentence for the user on what comes next.
        reason: String,
    },
    /// A `message` started run number `run`.
    RunStarted {
        /// Run number within this connection, from 1.
        run: u64,
        /// Whether the run answers a follow-up. In auto mode, a
        /// `graph_chosen` may still follow, after which it walks a new
        /// graph from the start.
        follow_up: bool,
        /// Whether the message answers the question the last run paused on;
        /// the run continues at the step that asked.
        answer: bool,
        /// Whether the run continues one that failed after doing some work
        /// (`run_failed` with `resumable: true`), at the step it stopped at.
        resuming: bool,
    },
    /// The run finished with an answer.
    RunFinished {
        /// The run.
        run: u64,
        /// The final answer.
        answer: String,
        /// Every step visited in this conversation.
        path: Vec<String>,
        /// The step a follow-up went back to; `null` if it answered from
        /// context, and for a first run.
        reentered: Option<String>,
        /// Token usage of this run.
        usage: Value,
    },
    /// The run paused to ask the user something. The next `message` is the
    /// answer; its run continues at the step that asked.
    RunPaused {
        /// The run.
        run: u64,
        /// The question for the user.
        question: String,
        /// The question asks the user to approve an action: offer to
        /// approve (a `message` with `approve: true`) or to answer in words,
        /// which declines it.
        confirm: bool,
        /// Every step visited in this conversation, ending with the step
        /// that asked.
        path: Vec<String>,
        /// Optional document/file names the model requested the user to upload.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        requested_documents: Vec<String>,
    },
    /// The agent saved facts about the user's company during run `run`.
    /// Follows the `tool_end` of `update_company_profile`.
    CompanyUpdated {
        /// The run.
        run: u64,
        /// The whole profile as now saved.
        company: CompanyProfile,
    },
    /// The run ended without an answer.
    RunFailed {
        /// The run.
        run: u64,
        /// See [`failure_code`].
        code: &'static str,
        /// Human-readable reason.
        message: String,
        /// Whether the run's work was kept: the next `message` (such as
        /// "continue") resumes at the step it stopped at. Otherwise the
        /// message was not kept; send it again to retry.
        resumable: bool,
    },
    /// The client's frame was refused. The connection stays open.
    Error {
        /// `bad_message`, `unknown_graph`, `unknown_document`,
        /// `not_started`, `busy`, `idle`, `agent_unavailable`,
        /// `nothing_to_approve` or `auto_unavailable`.
        code: &'static str,
        /// Human-readable reason.
        message: String,
    },
}

impl ServerMsg {
    /// An `error` frame.
    pub fn error(code: &'static str, message: impl Into<String>) -> Self {
        Self::Error {
            code,
            message: message.into(),
        }
    }

    /// The `run_finished` frame for `out`, or `run_paused` if it asked a
    /// question.
    pub fn finished(run: u64, out: &RunOutput) -> Self {
        if let Some(question) = &out.question {
            return Self::RunPaused {
                run,
                question: question.text.clone(),
                confirm: question.confirm,
                path: out.path.clone(),
                requested_documents: question.documents.clone(),
            };
        }
        Self::RunFinished {
            run,
            answer: out.answer.clone(),
            path: out.path.clone(),
            reentered: out.reentered.clone(),
            usage: serde_json::to_value(out.response.usage()).unwrap_or(Value::Null),
        }
    }

    /// The `run_failed` frame for `err`; `resumable` if the session kept
    /// the run's work.
    pub fn failed(run: u64, err: &RunError, resumable: bool) -> Self {
        Self::RunFailed {
            run,
            code: failure_code(err),
            message: err.to_string(),
            resumable,
        }
    }
}

/// `run_failed` codes: `unfinished` (ended away from a final step),
/// `max_turns` (the run's model-call budget is spent), `stopped` (a step used
/// its `max_turns`), `cancelled` (the client sent `cancel`), `model` (the
/// model provider or a tool failed). In auto mode also `routing` (no graph
/// could be picked for the message).
pub fn failure_code(err: &RunError) -> &'static str {
    match err {
        RunError::Unfinished { .. } => "unfinished",
        RunError::Prompt(PromptError::MaxTurns { .. }) => "max_turns",
        RunError::Prompt(PromptError::Cancelled { .. }) => "stopped",
        RunError::Prompt(_) => "model",
    }
}

/// A run's progress event as a frame: the event's fields plus `run`.
pub fn event_frame(run: u64, event: &RunEvent) -> Value {
    let mut value = serde_json::to_value(event).unwrap_or(Value::Null);
    if let Value::Object(fields) = &mut value {
        fields.insert("run".to_owned(), run.into());
    }
    value
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_client_frames() {
        let start: ClientMsg =
            serde_json::from_value(json!({ "type": "start", "graph": "g" })).unwrap();
        assert_eq!(
            start,
            ClientMsg::Start {
                graph: Some("g".into())
            }
        );
        let auto: ClientMsg = serde_json::from_value(json!({ "type": "start" })).unwrap();
        assert_eq!(auto, ClientMsg::Start { graph: None });
        let msg: ClientMsg = serde_json::from_value(
            json!({ "type": "message", "text": "t", "documents": ["doc_1"] }),
        )
        .unwrap();
        assert_eq!(
            msg,
            ClientMsg::Message {
                text: "t".into(),
                documents: vec!["doc_1".into()],
                approve: false,
            }
        );
        let plain: ClientMsg =
            serde_json::from_value(json!({ "type": "message", "text": "t" })).unwrap();
        assert_eq!(
            plain,
            ClientMsg::Message {
                text: "t".into(),
                documents: Vec::new(),
                approve: false,
            }
        );
        let yes: ClientMsg =
            serde_json::from_value(json!({ "type": "message", "text": "ja", "approve": true }))
                .unwrap();
        assert!(matches!(yes, ClientMsg::Message { approve: true, .. }));
        let cancel: ClientMsg = serde_json::from_value(json!({ "type": "cancel" })).unwrap();
        assert_eq!(cancel, ClientMsg::Cancel {});
        assert!(serde_json::from_value::<ClientMsg>(json!({ "type": "message" })).is_err());
        assert!(serde_json::from_value::<ClientMsg>(json!({ "type": "cancel", "x": 1 })).is_err());
    }

    #[test]
    fn event_frames_carry_the_run() {
        let frame = event_frame(3, &RunEvent::TextDelta { text: "a".into() });
        assert_eq!(
            frame,
            json!({ "type": "text_delta", "text": "a", "run": 3 })
        );
    }
}
