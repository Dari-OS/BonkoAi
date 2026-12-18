//! Conversations with a [`GraphAgent`]: streamed runs and follow-ups.

use std::collections::VecDeque;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};

use futures::{Stream, StreamExt};
use rig_agent::agent::{MultiTurnStreamItem, StreamingResult};
use rig_agent::completion::Usage;
use rig_agent::run::{PromptError, PromptResponse};
use rig_agent::streaming::{Item, StreamEvent};
use rig_core::message::Message;

use crate::event::{MAX_TOOL_OUTPUT, RunEvent, truncate};
use crate::state::{RunState, SharedState, lock};
use crate::{GraphAgent, NEXT_STEP, Question, REENTER_STEP, RunError, RunOutput};

/// What a session remembers between messages.
#[derive(Debug, Default, Clone)]
struct Conversation {
    history: Vec<Message>,
    /// Steps visited by every finished or paused run so far; empty before
    /// the first.
    path: Vec<String>,
    /// The question the last run paused on, asked at `path`'s last step.
    question: Option<Question>,
    /// The step at which the user approved a confirmation, while the walk
    /// is still there.
    approved: Option<String>,
    /// Why the last run stopped before finishing, at `path`'s last step:
    /// the next message continues there.
    interrupted: Option<String>,
}

/// Why [`Session::approve`] refused.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ApproveError {
    /// No question is pending, or the pending one is not a confirmation.
    #[error("nothing to approve: the agent is not waiting for a confirmation")]
    NothingToApprove,
}

/// A conversation with a [`GraphAgent`]. The first message walks the graph
/// from its start step. A run that calls `ask_user` pauses with a question
/// ([`RunOutput::question`]); the next message is the answer, and its run
/// continues the walk at the step that asked. Any other later message is a
/// follow-up: the model either answers it from the conversation, or calls
/// `reenter_step` to go back to the step it chooses and walks the graph from
/// there to a final step.
///
/// A run that fails after doing some work (its model-call budget or a step's
/// limit ran out, the model called a tool it may not use, or it ended away
/// from a final step) is kept too: the next message continues at the step
/// where it stopped ([`Session::is_resuming`]). A run that fails before the
/// model provider answers, or that the caller cancels by dropping its
/// stream, is not kept.
/// A question with `confirm` set asks the user to approve an action; answer
/// it with [`approve`](Self::approve) to approve, or with
/// [`send`](Self::send) to decline or correct it in words.
///
/// Send one message at a time: a message sent while another run of the same
/// session is going sees the conversation as it was before that run.
#[derive(Clone)]
pub struct Session {
    agent: GraphAgent,
    conversation: Arc<Mutex<Conversation>>,
}

impl Session {
    pub(crate) fn new(agent: GraphAgent) -> Self {
        Self {
            agent,
            conversation: Arc::default(),
        }
    }

    /// The agent this session talks to.
    pub fn agent(&self) -> &GraphAgent {
        &self.agent
    }

    /// Whether the next message is a follow-up to a finished run.
    pub fn is_follow_up(&self) -> bool {
        let conversation = self.conversation();
        !conversation.path.is_empty()
            && conversation.question.is_none()
            && conversation.interrupted.is_none()
    }

    /// Why the last run stopped before finishing, if it was kept: the next
    /// message continues at the step where it stopped.
    pub fn interrupted(&self) -> Option<String> {
        self.conversation().interrupted.clone()
    }

    /// Whether the next message continues a run that stopped before
    /// finishing.
    pub fn is_resuming(&self) -> bool {
        self.conversation().interrupted.is_some()
    }

    /// The question the last run paused on: the next message answers it.
    pub fn pending_question(&self) -> Option<Question> {
        self.conversation().question.clone()
    }

    /// Every step finished and paused runs visited, in order.
    pub fn path(&self) -> Vec<String> {
        self.conversation().path.clone()
    }

    /// The conversation so far: each finished or paused run's prompt, turns
    /// and tool results.
    pub fn history(&self) -> Vec<Message> {
        self.conversation().history.clone()
    }

    fn conversation(&self) -> std::sync::MutexGuard<'_, Conversation> {
        self.conversation.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Send `prompt` and stream the run. Nothing happens until the stream is
    /// polled; dropping it cancels the run. Only a run that finishes or
    /// pauses is kept in the conversation; after a failed one, the next
    /// message is sent as if it had not happened (so a pending question
    /// stays pending).
    ///
    /// `prompt` is text, or a user [`Message`] with several parts, such as
    /// text and images for a model that reads them.
    pub fn send(&self, prompt: impl Into<Message>) -> RunStream {
        self.start(prompt.into(), false)
    }

    /// Approve the pending confirmation and send `prompt` with it (such as
    /// "Yes, go ahead"). The run continues at the step that asked, where the
    /// tool calls the confirmation listed may now run. Refused unless the
    /// last run paused on a question with `confirm`.
    pub fn approve(&self, prompt: impl Into<Message>) -> Result<RunStream, ApproveError> {
        if !self
            .conversation()
            .question
            .as_ref()
            .is_some_and(|q| q.confirm)
        {
            return Err(ApproveError::NothingToApprove);
        }
        Ok(self.start(prompt.into(), true))
    }

    fn start(&self, prompt: Message, approves: bool) -> RunStream {
        let cfg = &self.agent.inner;
        let Conversation {
            history,
            path,
            question,
            interrupted,
            approved,
        } = self.conversation().clone();
        let history_len = history.len();

        let mut pending = VecDeque::new();
        let answered = question.and_then(|q| cfg.graph.resume(&path).ok().zip(Some(q)));
        let resumed = interrupted.and_then(|r| cfg.graph.resume(&path).ok().zip(Some(r)));
        let state = if let Some((walk, question)) = answered {
            pending.push_back(step_event(&walk));
            RunState::answering(walk, question, approved, approves)
        } else if let Some((walk, reason)) = resumed {
            pending.push_back(step_event(&walk));
            RunState::resuming(walk, reason)
        } else if path.is_empty() {
            let walk = cfg.graph.walk();
            pending.push_back(step_event(&walk));
            RunState::walking(walk)
        } else {
            // The graph is the one these steps were walked on, so every id exists.
            match cfg.graph.resume(&path) {
                Ok(walk) => RunState::resting(walk),
                Err(_) => RunState::walking(cfg.graph.walk()),
            }
        };
        let state: SharedState = Arc::new(Mutex::new(state));

        let inner = self
            .agent
            .rig_agent(state.clone())
            .prompt(prompt)
            .history(history)
            .max_turns(cfg.max_turns)
            .add_hook(
                crate::StepHook::new(state.clone(), cfg.preamble.clone(), cfg.tool_names.clone())
                    .global_tools(cfg.global_tools.clone())
                    .context(cfg.context.clone())
                    .confirm(cfg.confirm.clone()),
            )
            .stream();

        RunStream {
            inner,
            state,
            conversation: self.conversation.clone(),
            history_len,
            pending,
            end: End::Running,
        }
    }
}

/// One item of a [`RunStream`].
// `Done` comes once per run, so its size does not matter.
#[allow(clippy::large_enum_variant)]
#[derive(Debug)]
pub enum RunItem {
    /// Progress.
    Event(RunEvent),
    /// The run's result; always the last item.
    Done(Result<RunOutput, RunError>),
}

/// A run in progress: [`RunItem::Event`]s, then one [`RunItem::Done`].
/// Dropping it cancels the run.
pub struct RunStream {
    inner: StreamingResult,
    state: SharedState,
    conversation: Arc<Mutex<Conversation>>,
    /// Messages the conversation held when the run started.
    history_len: usize,
    pending: VecDeque<RunEvent>,
    end: End,
}

impl RunStream {
    /// Wait for the run to end, ignoring its events.
    pub async fn finish(mut self) -> Result<RunOutput, RunError> {
        while let Some(item) = self.next().await {
            if let RunItem::Done(result) = item {
                return result;
            }
        }
        Err(cancelled("the run stream ended twice"))
    }

    fn on_item(&mut self, item: MultiTurnStreamItem) -> Option<Result<RunOutput, RunError>> {
        match item {
            MultiTurnStreamItem::StreamAssistantItem(Item::Event(StreamEvent::Text {
                text,
                ..
            })) => self.pending.push_back(RunEvent::TextDelta { text }),
            MultiTurnStreamItem::ToolExecutionStarted { tool_call } => {
                self.pending.push_back(RunEvent::ToolStart {
                    id: tool_call.id.to_string(),
                    name: tool_call.function.name.to_string(),
                    args: serde_json::Value::Object(tool_call.function.arguments),
                })
            }
            MultiTurnStreamItem::ToolResult { tool_result } => {
                let text: Vec<String> = tool_result
                    .content
                    .iter()
                    .map(|c| c.to_text("[image]"))
                    .collect();
                let (output, truncated) = truncate(text.join("\n"), MAX_TOOL_OUTPUT);
                let name = tool_result.name.to_string();
                let moved = !tool_result.is_error && (name == NEXT_STEP || name == REENTER_STEP);
                self.pending.push_back(RunEvent::ToolEnd {
                    id: tool_result.call.to_string(),
                    name,
                    ok: !tool_result.is_error,
                    output,
                    truncated,
                });
                if moved {
                    let event = step_event(&lock(&self.state).walk);
                    self.pending.push_back(event);
                }
            }
            MultiTurnStreamItem::ModelTurnRetried { turn } => {
                self.pending.push_back(RunEvent::Retry { turn })
            }
            MultiTurnStreamItem::FinalResponse(response) => return Some(self.finished(response)),
            _ => {}
        }
        None
    }

    #[allow(clippy::result_large_err)] // `RunError` is the crate's error type.
    fn finished(&self, response: PromptResponse) -> Result<RunOutput, RunError> {
        let state = lock(&self.state);
        let path = state.walk.path().to_vec();
        let answer = response.output();
        let mut conversation = self.conversation.lock().unwrap_or_else(|p| p.into_inner());
        conversation
            .history
            .extend(response.messages().iter().cloned());
        conversation.path.clone_from(&path);
        conversation.question = None;
        conversation.approved = None;
        if !state.can_finish() {
            let error = RunError::Unfinished {
                step: state.walk.current_id().to_owned(),
                path,
                answer,
            };
            conversation.interrupted = Some(error.to_string());
            return Err(error);
        }
        conversation.interrupted = None;
        Ok(RunOutput {
            answer,
            question: None,
            path,
            reentered: state.reentered.clone(),
            response,
        })
    }

    /// The run stopped. If it called `ask_user`, that is a pause: keep its
    /// history and return the question. Otherwise it failed; if the error
    /// carries the run's history, keep that so the next message continues
    /// where it stopped.
    #[allow(clippy::result_large_err)] // `RunError` is the crate's error type.
    fn stopped(&self, error: PromptError) -> Result<RunOutput, RunError> {
        let state = lock(&self.state);
        let (Some(question), PromptError::Cancelled { chat_history, .. }) = (&state.asked, &error)
        else {
            if let Some(history) = run_history(&error).filter(|h| h.len() > self.history_len) {
                let mut conversation = self.conversation.lock().unwrap_or_else(|p| p.into_inner());
                conversation.history = history.to_vec();
                conversation.path = state.walk.path().to_vec();
                conversation.question = None;
                conversation.approved = None;
                conversation.interrupted = Some(error.to_string());
            }
            return Err(RunError::Prompt(error));
        };
        let path = state.walk.path().to_vec();
        let mut response = PromptResponse::new(question.text.clone(), Usage::default());
        response.messages = chat_history
            .get(self.history_len..)
            .unwrap_or_default()
            .to_vec();
        let mut conversation = self.conversation.lock().unwrap_or_else(|p| p.into_inner());
        conversation.history.clone_from(chat_history);
        conversation.path.clone_from(&path);
        conversation.question = Some(question.clone());
        conversation.interrupted = None;
        conversation.approved = state.approved.clone();
        Ok(RunOutput {
            answer: question.text.clone(),
            question: Some(question.clone()),
            path,
            reentered: state.reentered.clone(),
            response,
        })
    }
}

impl Stream for RunStream {
    type Item = RunItem;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<RunItem>> {
        loop {
            // Events produced alongside the result go out before it.
            if let Some(event) = self.pending.pop_front() {
                return Poll::Ready(Some(RunItem::Event(event)));
            }
            match std::mem::replace(&mut self.end, End::Ended) {
                End::Running => self.end = End::Running,
                End::Result(result) => return Poll::Ready(Some(RunItem::Done(*result))),
                End::Ended => return Poll::Ready(None),
            }
            let result = match self.inner.poll_next_unpin(cx) {
                Poll::Pending => return Poll::Pending,
                Poll::Ready(None) => Some(Err(cancelled("the run ended without an answer"))),
                Poll::Ready(Some(Err(e))) => Some(self.stopped(e)),
                Poll::Ready(Some(Ok(item))) => self.on_item(item),
            };
            if let Some(result) = result {
                self.end = End::Result(Box::new(result));
            }
        }
    }
}

/// How far a [`RunStream`] has got.
enum End {
    Running,
    /// The result, waiting for the events before it to be taken.
    Result(Box<Result<RunOutput, RunError>>),
    Ended,
}

fn step_event(walk: &bonko_graph::Walk) -> RunEvent {
    RunEvent::Step {
        id: walk.current_id().to_owned(),
        title: walk.current().title.clone(),
        path: walk.path().to_vec(),
    }
}

/// The history a failed run's error carries: everything up to the failure,
/// the conversation before the run included.
fn run_history(error: &PromptError) -> Option<&[Message]> {
    match error {
        PromptError::MaxTurns { chat_history, .. }
        | PromptError::Cancelled { chat_history, .. }
        | PromptError::OutputSchemaMismatch { chat_history, .. }
        | PromptError::UnknownToolCall { chat_history, .. } => Some(chat_history),
        _ => None,
    }
}

fn cancelled(reason: &str) -> RunError {
    RunError::Prompt(PromptError::Cancelled {
        chat_history: Vec::new(),
        reason: reason.to_owned(),
    })
}
