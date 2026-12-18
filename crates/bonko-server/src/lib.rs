//! WebSocket API for BonkoAi graph agents.
//!
//! One WebSocket connection is one conversation with an agent on one graph:
//! the client sends `start`, then `message`s; the server streams each run's
//! steps, tool calls and text, then its answer. Follow-up messages are
//! answered from the conversation or re-enter the graph at a step the model
//! picks. See [`protocol`] and the README for the frames.
//!
//! [`Server::router`] gives an axum router; the `bonko-server` binary serves
//! it with the default model and the four bundled tools.

pub mod protocol;

use std::collections::BTreeMap;
use std::net::IpAddr;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use anyhow::Context as _;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as UrlPath, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use bonko_agent::bonko_graph::Graph;
use bonko_agent::{GraphAgent, RunItem, RunStream, Session};
use futures::future::BoxFuture;
use futures::{SinkExt, StreamExt};
use serde::Serialize;
use serde_json::json;

use crate::protocol::{ClientMsg, PROTOCOL_VERSION, ServerMsg, event_frame};

/// Largest frame a client may send.
pub const MAX_FRAME: usize = 64 * 1024;

/// How often the server pings an idle connection.
const PING_EVERY: Duration = Duration::from_secs(30);

/// The agent for one conversation, and how to release what it holds (such
/// as a browser tab) when the connection closes.
pub struct SessionAgent {
    /// The agent.
    pub agent: GraphAgent,
    /// Run once when the conversation ends.
    pub close: Option<BoxFuture<'static, ()>>,
}

impl From<GraphAgent> for SessionAgent {
    fn from(agent: GraphAgent) -> Self {
        Self { agent, close: None }
    }
}

/// Builds the agent for a conversation on a graph.
pub type AgentFactory = Arc<dyn Fn(&Graph) -> anyhow::Result<SessionAgent> + Send + Sync>;

/// The server's graphs, agent factory and limits.
#[derive(Clone)]
pub struct Server {
    graphs: Arc<BTreeMap<String, Graph>>,
    factory: AgentFactory,
    allowed_origins: Arc<Vec<String>>,
    max_sessions: usize,
    sessions: Arc<AtomicUsize>,
}

impl Server {
    /// A server for `graphs` (by id) whose conversations get agents from
    /// `factory`.
    pub fn new(
        graphs: BTreeMap<String, Graph>,
        factory: impl Fn(&Graph) -> anyhow::Result<SessionAgent> + Send + Sync + 'static,
    ) -> Self {
        Self {
            graphs: Arc::new(graphs),
            factory: Arc::new(factory),
            allowed_origins: Arc::default(),
            max_sessions: 8,
            sessions: Arc::default(),
        }
    }

    /// Browser origins allowed to open a WebSocket, such as
    /// `http://localhost:5173`. Empty (the default) allows loopback origins
    /// only. Clients that send no `Origin` (non-browser) are always allowed.
    pub fn allowed_origins(mut self, origins: Vec<String>) -> Self {
        self.allowed_origins = Arc::new(origins);
        self
    }

    /// Most open WebSocket connections at once. Default 8.
    pub fn max_sessions(mut self, max: usize) -> Self {
        self.max_sessions = max;
        self
    }

    /// The HTTP routes: `GET /health`, `GET /graphs`, `GET /graphs/{id}`,
    /// `GET /ws`.
    pub fn router(self) -> Router {
        Router::new()
            .route("/health", get(|| async { "ok" }))
            .route("/graphs", get(list_graphs))
            .route("/graphs/{id}", get(get_graph))
            .route("/ws", get(open_socket))
            .with_state(self)
    }

    fn origin_allowed(&self, headers: &HeaderMap) -> bool {
        let Some(origin) = headers.get(header::ORIGIN) else {
            return true;
        };
        let Ok(origin) = origin.to_str() else {
            return false;
        };
        if self.allowed_origins.is_empty() {
            is_loopback_origin(origin)
        } else {
            self.allowed_origins
                .iter()
                .any(|o| o.trim_end_matches('/') == origin)
        }
    }
}

/// Every `*.json` file in `dir` as a graph, keyed by file stem.
pub fn load_graphs(dir: impl AsRef<Path>) -> anyhow::Result<BTreeMap<String, Graph>> {
    let dir = dir.as_ref();
    let mut graphs = BTreeMap::new();
    let entries =
        std::fs::read_dir(dir).with_context(|| format!("reading graphs from {}", dir.display()))?;
    for entry in entries {
        let path = entry?.path();
        if path.extension().is_none_or(|e| e != "json") {
            continue;
        }
        let Some(id) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let graph = Graph::from_path(&path).with_context(|| path.display().to_string())?;
        graphs.insert(id.to_owned(), graph);
    }
    Ok(graphs)
}

/// Whether `origin` (`scheme://host[:port]`) names this machine.
pub fn is_loopback_origin(origin: &str) -> bool {
    let Some((_, rest)) = origin.split_once("://") else {
        return false;
    };
    let host = if let Some(v6) = rest.strip_prefix('[') {
        v6.split(']').next().unwrap_or_default()
    } else {
        rest.split([':', '/']).next().unwrap_or_default()
    };
    host.eq_ignore_ascii_case("localhost")
        || host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

#[derive(Serialize)]
struct GraphSummary<'a> {
    id: &'a str,
    start: &'a str,
    title: &'a str,
    steps: usize,
}

async fn list_graphs(State(server): State<Server>) -> Json<serde_json::Value> {
    let list: Vec<GraphSummary> = server
        .graphs
        .iter()
        .map(|(id, g)| GraphSummary {
            id,
            start: g.start(),
            title: g.step(g.start()).map(|s| s.title.as_str()).unwrap_or(""),
            steps: g.steps().len(),
        })
        .collect();
    Json(json!(list))
}

async fn get_graph(State(server): State<Server>, UrlPath(id): UrlPath<String>) -> Response {
    match server.graphs.get(&id) {
        Some(g) => Json(g.spec().clone()).into_response(),
        None => (StatusCode::NOT_FOUND, "no such graph").into_response(),
    }
}

/// Counts an open connection until dropped.
struct Slot(Arc<AtomicUsize>);

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

async fn open_socket(
    State(server): State<Server>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if !server.origin_allowed(&headers) {
        return (StatusCode::FORBIDDEN, "origin not allowed").into_response();
    }
    let max = server.max_sessions;
    let taken = server
        .sessions
        .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| {
            (n < max).then_some(n + 1)
        });
    if taken.is_err() {
        return (StatusCode::SERVICE_UNAVAILABLE, "too many open sessions").into_response();
    }
    let slot = Slot(server.sessions.clone());
    ws.max_message_size(MAX_FRAME)
        .max_frame_size(MAX_FRAME)
        .on_upgrade(move |socket| async move {
            let _slot = slot;
            Connection::new(server).serve(socket).await;
        })
}

/// An open conversation.
struct Open {
    session: Session,
    close: Option<BoxFuture<'static, ()>>,
}

/// One WebSocket connection's state.
struct Connection {
    server: Server,
    open: Option<Open>,
    run: Option<(u64, RunStream)>,
    runs: u64,
}

/// What the connection should do after handling a client frame.
enum Flow {
    Continue,
    Close,
}

impl Connection {
    fn new(server: Server) -> Self {
        Self {
            server,
            open: None,
            run: None,
            runs: 0,
        }
    }

    async fn serve(mut self, socket: WebSocket) {
        let (mut tx, mut rx) = socket.split();
        let mut ping = tokio::time::interval(PING_EVERY);
        ping.tick().await;

        loop {
            let frames = tokio::select! {
                msg = rx.next() => match msg {
                    Some(Ok(Message::Text(text))) => self.on_client(&text),
                    Some(Ok(Message::Binary(_))) => {
                        vec![json(&ServerMsg::error("bad_message", "frames must be JSON text"))]
                    }
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    Some(Ok(_)) => Vec::new(),
                },
                (run, item) = next_item(&mut self.run) => self.on_run_item(run, item),
                _ = ping.tick() => {
                    if tx.send(Message::Ping(Default::default())).await.is_err() {
                        break;
                    }
                    Vec::new()
                }
            };
            let mut flow = Flow::Continue;
            for frame in frames {
                if tx.send(Message::Text(frame.into())).await.is_err() {
                    flow = Flow::Close;
                    break;
                }
            }
            if let Flow::Close = flow {
                break;
            }
        }

        // Dropping the stream cancels a run in progress.
        self.run = None;
        self.close_conversation().await;
    }

    async fn close_conversation(&mut self) {
        if let Some(close) = self.open.take().and_then(|o| o.close) {
            close.await;
        }
    }

    fn on_client(&mut self, text: &str) -> Vec<String> {
        let msg: ClientMsg = match serde_json::from_str(text) {
            Ok(msg) => msg,
            Err(e) => return vec![json(&ServerMsg::error("bad_message", e.to_string()))],
        };
        let reply = match msg {
            ClientMsg::Start { graph } => self.start(&graph),
            ClientMsg::Message { text } => self.message(text),
            ClientMsg::Cancel {} => match self.run.take() {
                Some((run, _stream)) => ServerMsg::RunFailed {
                    run,
                    code: "cancelled",
                    message: "the client cancelled the run".to_owned(),
                },
                None => ServerMsg::error("idle", "no run is in progress"),
            },
        };
        vec![json(&reply)]
    }

    fn start(&mut self, graph_id: &str) -> ServerMsg {
        if self.run.is_some() {
            return ServerMsg::error("busy", "a run is in progress; cancel it first");
        }
        let Some(graph) = self.server.graphs.get(graph_id) else {
            let known: Vec<&str> = self.server.graphs.keys().map(String::as_str).collect();
            return ServerMsg::error(
                "unknown_graph",
                format!("no graph `{graph_id}`; graphs: {}", known.join(", ")),
            );
        };
        let agent = match (self.server.factory)(graph) {
            Ok(agent) => agent,
            Err(e) => {
                tracing::error!("building the agent for {graph_id}: {e:#}");
                return ServerMsg::error("agent_unavailable", format!("{e:#}"));
            }
        };
        // The earlier conversation's cleanup runs in the background.
        if let Some(close) = self.open.take().and_then(|o| o.close) {
            tokio::spawn(close);
        }
        self.open = Some(Open {
            session: agent.agent.session(),
            close: agent.close,
        });
        ServerMsg::Ready {
            graph: graph_id.to_owned(),
            spec: graph.spec().clone(),
            protocol: PROTOCOL_VERSION,
        }
    }

    fn message(&mut self, text: String) -> ServerMsg {
        let Some(open) = &self.open else {
            return ServerMsg::error("not_started", "send `start` with a graph first");
        };
        if self.run.is_some() {
            return ServerMsg::error("busy", "a run is in progress; wait for it or cancel it");
        }
        if text.trim().is_empty() {
            return ServerMsg::error("bad_message", "the message is empty");
        }
        self.runs += 1;
        let follow_up = open.session.is_follow_up();
        self.run = Some((self.runs, open.session.send(text)));
        ServerMsg::RunStarted {
            run: self.runs,
            follow_up,
        }
    }

    fn on_run_item(&mut self, run: u64, item: Option<RunItem>) -> Vec<String> {
        match item {
            Some(RunItem::Event(event)) => vec![event_frame(run, &event).to_string()],
            Some(RunItem::Done(result)) => {
                self.run = None;
                let msg = match &result {
                    Ok(out) => ServerMsg::finished(run, out),
                    Err(e) => {
                        tracing::warn!("run {run} failed: {e}");
                        ServerMsg::failed(run, e)
                    }
                };
                vec![json(&msg)]
            }
            None => {
                self.run = None;
                Vec::new()
            }
        }
    }
}

/// The next item of the run in progress; never resolves when there is none.
async fn next_item(run: &mut Option<(u64, RunStream)>) -> (u64, Option<RunItem>) {
    match run {
        Some((id, stream)) => (*id, stream.next().await),
        None => std::future::pending().await,
    }
}

fn json(msg: &ServerMsg) -> String {
    serde_json::to_string(msg).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_origins() {
        for ok in [
            "http://localhost:3000",
            "http://127.0.0.1",
            "https://[::1]:8443",
            "http://LOCALHOST",
        ] {
            assert!(is_loopback_origin(ok), "{ok}");
        }
        for bad in [
            "https://example.com",
            "http://localhost.evil.com",
            "http://10.0.0.1",
            "null",
        ] {
            assert!(!is_loopback_origin(bad), "{bad}");
        }
    }
}
