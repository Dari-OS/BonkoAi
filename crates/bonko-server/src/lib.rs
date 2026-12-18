//! WebSocket API for BonkoAi graph agents.
//!
//! One WebSocket connection is one conversation with an agent on one graph:
//! the client sends `start`, then `message`s; the server streams each run's
//! steps, tool calls and text, then its answer. Follow-up messages are
//! answered from the conversation or re-enter the graph at a step the model
//! picks. See [`protocol`] and the README for the frames.
//!
//! Documents (text, PDFs, images) are uploaded over HTTP
//! (`POST /documents`) and attached to a `message` by id; see [`documents`].
//!
//! Everything but `/health` and `/graphs` needs a logged-in user (see
//! [`accounts`]): a session token from `POST /auth/register` or
//! `POST /auth/login`, sent as `Authorization: Bearer <token>` or in the
//! `bonko_session` cookie. Each user has a company profile ([`company`]),
//! filled in over `PUT`/`PATCH /me/company` or by the agent in a
//! conversation; every conversation shows it to the model.
//!
//! [`Server::router`] gives an axum router; the `bonko-server` binary serves
//! it with the default model and the four bundled tools.

pub mod accounts;
pub mod company;
pub mod documents;
mod gmail;
pub mod protocol;

use std::collections::BTreeMap;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use anyhow::Context as _;
use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{DefaultBodyLimit, Path as UrlPath, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use bonko_agent::bonko_graph::Graph;
use bonko_agent::{GraphAgentBuilder, RunEvent, RunItem, RunStream, Session};
use futures::future::BoxFuture;
use futures::{FutureExt, SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::accounts::{AccountError, Accounts, Login, User};
use crate::company::{
    CompanyProfile, UPDATE_COMPANY_PROFILE, UpdateCompanyProfile, render_context,
};
use crate::documents::{Documents, Limits, UploadError, message_with};
use crate::protocol::{ClientMsg, PROTOCOL_VERSION, ServerMsg, event_frame};

/// Largest frame a client may send.
pub const MAX_FRAME: usize = 64 * 1024;

/// How often the server pings an idle connection.
const PING_EVERY: Duration = Duration::from_secs(30);

/// Name of the cookie that holds the session token.
pub const SESSION_COOKIE: &str = "bonko_session";

/// The agent for one conversation, still to be built, and how to release
/// what it holds (such as a browser tab) when the connection closes. The
/// server adds the user's company profile and the tool that saves it.
pub struct SessionAgent {
    /// The agent with its model and tools.
    pub agent: GraphAgentBuilder,
    /// Run once when the conversation ends.
    pub close: Option<BoxFuture<'static, ()>>,
}

impl From<GraphAgentBuilder> for SessionAgent {
    fn from(agent: GraphAgentBuilder) -> Self {
        Self { agent, close: None }
    }
}

/// What the server provides a conversation's agent.
#[derive(Debug, Clone)]
pub struct ConversationEnv {
    /// A folder that holds the files the user attached in this
    /// conversation, by their names, for a browser to upload. Removed when
    /// the conversation ends.
    pub files: PathBuf,
}

/// Builds the agent for a conversation on a graph.
pub type AgentFactory =
    Arc<dyn Fn(&Graph, &ConversationEnv) -> anyhow::Result<SessionAgent> + Send + Sync>;

/// The server's graphs, agent factory and limits.
#[derive(Clone)]
pub struct Server {
    graphs: Arc<BTreeMap<String, Graph>>,
    accounts: Accounts,
    creation_graph: Option<Arc<str>>,
    factory: AgentFactory,
    allowed_origins: Arc<Vec<String>>,
    max_sessions: usize,
    sessions: Arc<AtomicUsize>,
    documents: Documents,
    gmail: Option<Arc<gmail::Gmail>>,
}

impl Server {
    /// A server for `graphs` (by id) and the users in `accounts`, whose
    /// conversations get agents from `factory`.
    pub fn new(
        graphs: BTreeMap<String, Graph>,
        accounts: Accounts,
        factory: impl Fn(&Graph, &ConversationEnv) -> anyhow::Result<SessionAgent>
        + Send
        + Sync
        + 'static,
    ) -> Self {
        Self {
            graphs: Arc::new(graphs),
            accounts,
            creation_graph: None,
            factory: Arc::new(factory),
            allowed_origins: Arc::default(),
            max_sessions: 8,
            sessions: Arc::default(),
            documents: Documents::default(),
            gmail: None,
        }
    }

    /// Browser origins allowed to open a WebSocket, such as
    /// `http://localhost:5173`. Empty (the default) allows loopback origins
    /// only. Clients that send no `Origin` (non-browser) are always allowed.
    pub fn allowed_origins(mut self, origins: Vec<String>) -> Self {
        self.allowed_origins = Arc::new(origins);
        self
    }

    /// The graph that founds a company: its conversations ask the agent to
    /// save the new company's facts as they are settled. `GET /graphs` and
    /// `GET /me` name it, so a client can offer it to users without a
    /// company yet.
    pub fn creation_graph(mut self, id: impl Into<String>) -> Self {
        self.creation_graph = Some(Arc::from(id.into()));
        self
    }

    /// Most open WebSocket connections at once. Default 8.
    pub fn max_sessions(mut self, max: usize) -> Self {
        self.max_sessions = max;
        self
    }

    /// Limits on uploaded documents. Default: 16 MiB an upload, 1 MiB of
    /// text a document, 32 MiB in all, attachable for an hour.
    pub fn document_limits(mut self, limits: Limits) -> Self {
        self.documents = Documents::new(limits);
        self
    }

    /// The HTTP routes: `GET /health`, `GET /graphs`, `GET /graphs/{id}`,
    /// `POST /auth/register`, `POST /auth/login`, `POST /auth/logout`,
    /// `GET /me`, `GET`/`PUT`/`PATCH /me/company`, `POST /documents`,
    /// `DELETE /documents/{id}`, `GET /ws`.
    pub fn router(self) -> Router {
        let max_upload = self.documents.limits().max_upload;
        Router::new()
            .merge(gmail::routes())
            .route("/health", get(|| async { "ok" }))
            .route("/graphs", get(list_graphs))
            .route("/graphs/{id}", get(get_graph))
            .route("/auth/register", post(register))
            .route("/auth/login", post(login))
            .route("/auth/logout", post(logout))
            .route("/me", get(me))
            .route(
                "/me/company",
                get(get_company).put(put_company).patch(patch_company),
            )
            .route(
                "/documents",
                post(upload_document).layer(DefaultBodyLimit::max(max_upload)),
            )
            .route("/documents/{id}", delete(delete_document))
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

    /// The logged-in user and their token, or the response refusing the
    /// request: 403 for a foreign origin, 401 without a current session.
    async fn authenticate(&self, headers: &HeaderMap) -> Result<(User, String), Response> {
        if !self.origin_allowed(headers) {
            return Err(api_error(
                StatusCode::FORBIDDEN,
                "origin_not_allowed",
                "origin not allowed",
            ));
        }
        let Some(token) = session_token(headers) else {
            return Err(api_error(
                StatusCode::UNAUTHORIZED,
                "not_logged_in",
                "log in first: send `Authorization: Bearer <token>` or the session cookie",
            ));
        };
        let accounts = self.accounts.clone();
        let lookup = token.clone();
        match blocking(move || accounts.user_for_token(&lookup)).await {
            Ok(Some(user)) => Ok((user, token)),
            Ok(None) => Err(api_error(
                StatusCode::UNAUTHORIZED,
                "not_logged_in",
                "the session has expired or was ended; log in again",
            )),
            Err(e) => Err(account_error(e)),
        }
    }
}

/// The session token of a request: the `Authorization: Bearer` header, else
/// the session cookie.
fn session_token(headers: &HeaderMap) -> Option<String> {
    let bearer = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .map(str::trim);
    if let Some(token) = bearer.filter(|t| !t.is_empty()) {
        return Some(token.to_owned());
    }
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(name, value)| *name == SESSION_COOKIE && !value.is_empty())
        .map(|(_, value)| value.to_owned())
}

/// Runs a blocking account operation off the async runtime.
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, AccountError> + Send + 'static,
) -> Result<T, AccountError> {
    tokio::task::spawn_blocking(f)
        .await
        .unwrap_or_else(|e| Err(AccountError::Hash(e.to_string())))
}

/// A JSON error body: `{code, message}`.
fn api_error(status: StatusCode, code: &str, message: impl Into<String>) -> Response {
    let message: String = message.into();
    (status, Json(json!({ "code": code, "message": message }))).into_response()
}

fn account_error(e: AccountError) -> Response {
    let (status, code) = match &e {
        AccountError::BadUsername => (StatusCode::BAD_REQUEST, "invalid_username"),
        AccountError::BadPassword => (StatusCode::BAD_REQUEST, "invalid_password"),
        AccountError::Taken => (StatusCode::CONFLICT, "username_taken"),
        AccountError::WrongCredentials => (StatusCode::UNAUTHORIZED, "wrong_credentials"),
        AccountError::InvalidProfile(_) => (StatusCode::UNPROCESSABLE_ENTITY, "invalid_profile"),
        AccountError::Storage(_) | AccountError::Hash(_) => {
            tracing::error!("accounts: {e}");
            return api_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "internal",
                "the account store failed",
            );
        }
    };
    api_error(status, code, e.to_string())
}

/// A JSON request body, or a 400 response.
fn parse_body<T: serde::de::DeserializeOwned>(body: &[u8]) -> Result<T, Response> {
    serde_json::from_slice(body)
        .map_err(|e| api_error(StatusCode::BAD_REQUEST, "bad_request", e.to_string()))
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
    /// Whether this is the graph that founds a company.
    creates_company: bool,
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
            creates_company: server.creation_graph.as_deref() == Some(id.as_str()),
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

#[derive(Deserialize)]
struct Credentials {
    username: String,
    password: String,
}

/// The `Set-Cookie` value carrying `login`'s token.
fn session_cookie(login: &Login) -> String {
    let max_age = (login.expires_at
        - std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or_default())
    .max(0);
    format!(
        "{SESSION_COOKIE}={}; Path=/; HttpOnly; SameSite=Strict; Max-Age={max_age}",
        login.token
    )
}

fn logged_in(status: StatusCode, login: Login) -> Response {
    let cookie = session_cookie(&login);
    (status, [(header::SET_COOKIE, cookie)], Json(login)).into_response()
}

/// `POST /auth/register` with `{username, password}`: makes the account and
/// logs it in. Answers 201 `{user, token, expires_at}` and sets the session
/// cookie.
async fn register(State(server): State<Server>, headers: HeaderMap, body: Bytes) -> Response {
    if !server.origin_allowed(&headers) {
        return api_error(
            StatusCode::FORBIDDEN,
            "origin_not_allowed",
            "origin not allowed",
        );
    }
    let creds: Credentials = match parse_body(&body) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let accounts = server.accounts.clone();
    match blocking(move || accounts.register(&creds.username, &creds.password)).await {
        Ok(login) => logged_in(StatusCode::CREATED, login),
        Err(e) => account_error(e),
    }
}

/// `POST /auth/login` with `{username, password}`: answers 200
/// `{user, token, expires_at}` and sets the session cookie.
async fn login(State(server): State<Server>, headers: HeaderMap, body: Bytes) -> Response {
    if !server.origin_allowed(&headers) {
        return api_error(
            StatusCode::FORBIDDEN,
            "origin_not_allowed",
            "origin not allowed",
        );
    }
    let creds: Credentials = match parse_body(&body) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let accounts = server.accounts.clone();
    match blocking(move || accounts.login(&creds.username, &creds.password)).await {
        Ok(login) => logged_in(StatusCode::OK, login),
        Err(e) => account_error(e),
    }
}

/// `POST /auth/logout`: ends the session and clears the cookie.
async fn logout(State(server): State<Server>, headers: HeaderMap) -> Response {
    let (_, token) = match server.authenticate(&headers).await {
        Ok(found) => found,
        Err(r) => return r,
    };
    let accounts = server.accounts.clone();
    match blocking(move || accounts.logout(&token)).await {
        Ok(()) => (
            StatusCode::NO_CONTENT,
            [(
                header::SET_COOKIE,
                format!("{SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"),
            )],
        )
            .into_response(),
        Err(e) => account_error(e),
    }
}

/// `GET /me`: `{user, company, creation_graph}`.
async fn me(State(server): State<Server>, headers: HeaderMap) -> Response {
    let (user, _) = match server.authenticate(&headers).await {
        Ok(found) => found,
        Err(r) => return r,
    };
    let accounts = server.accounts.clone();
    let id = user.id;
    match blocking(move || accounts.company(id)).await {
        Ok(company) => Json(json!({
            "user": user,
            "company": company,
            "creation_graph": server.creation_graph.as_deref(),
        }))
        .into_response(),
        Err(e) => account_error(e),
    }
}

/// `GET /me/company`: the profile; every field `null` if nothing is saved.
async fn get_company(State(server): State<Server>, headers: HeaderMap) -> Response {
    let (user, _) = match server.authenticate(&headers).await {
        Ok(found) => found,
        Err(r) => return r,
    };
    let accounts = server.accounts.clone();
    match blocking(move || accounts.company(user.id)).await {
        Ok(company) => Json(company).into_response(),
        Err(e) => account_error(e),
    }
}

/// `PUT /me/company` with a whole profile: replaces it; fields left out
/// become `null`. Answers the saved profile.
async fn put_company(State(server): State<Server>, headers: HeaderMap, body: Bytes) -> Response {
    let (user, _) = match server.authenticate(&headers).await {
        Ok(found) => found,
        Err(r) => return r,
    };
    let profile = match parse_body::<serde_json::Value>(&body)
        .and_then(|v| CompanyProfile::from_json(v).map_err(|e| account_error(e.into())))
    {
        Ok(p) => p,
        Err(r) => return r,
    };
    let accounts = server.accounts.clone();
    match blocking(move || accounts.set_company(user.id, profile)).await {
        Ok(company) => Json(company).into_response(),
        Err(e) => account_error(e),
    }
}

/// `PATCH /me/company` with some fields: sets them (`null` clears one) and
/// keeps the rest. Answers the saved profile.
async fn patch_company(State(server): State<Server>, headers: HeaderMap, body: Bytes) -> Response {
    let (user, _) = match server.authenticate(&headers).await {
        Ok(found) => found,
        Err(r) => return r,
    };
    let patch: serde_json::Map<String, serde_json::Value> = match parse_body(&body) {
        Ok(p) => p,
        Err(r) => return r,
    };
    let accounts = server.accounts.clone();
    match blocking(move || accounts.update_company(user.id, &patch)).await {
        Ok(company) => Json(company).into_response(),
        Err(e) => account_error(e),
    }
}

#[derive(Deserialize)]
struct UploadQuery {
    name: Option<String>,
}

/// `POST /documents?name=FILE` with the file's bytes (UTF-8 text, a PDF, or
/// a PNG or JPEG image) as the body: stores it and answers
/// `{id, name, format, bytes}`.
async fn upload_document(
    State(server): State<Server>,
    headers: HeaderMap,
    Query(query): Query<UploadQuery>,
    body: Bytes,
) -> Response {
    let (user, _) = match server.authenticate(&headers).await {
        Ok(found) => found,
        Err(r) => return r,
    };
    let name = query.name.unwrap_or_else(|| "document".to_owned());
    // Reading a PDF is CPU work.
    let documents = server.documents.clone();
    let added = tokio::task::spawn_blocking(move || documents.add(user.id, &name, &body))
        .await
        .unwrap_or_else(|_| {
            Err(UploadError::Unreadable(
                "the upload could not be read".to_owned(),
            ))
        });
    match added {
        Ok(up) => (StatusCode::CREATED, Json(up)).into_response(),
        Err(e) => {
            let limits = server.documents.limits();
            let (status, msg) = match e {
                UploadError::Empty => (StatusCode::BAD_REQUEST, "the document is empty".to_owned()),
                UploadError::TooLarge => (
                    StatusCode::PAYLOAD_TOO_LARGE,
                    format!(
                        "uploads are limited to {} bytes, and a document's text to {} bytes",
                        limits.max_upload, limits.max_document
                    ),
                ),
                UploadError::Unsupported(why) => (StatusCode::UNSUPPORTED_MEDIA_TYPE, why),
                UploadError::Unreadable(why) => (StatusCode::UNPROCESSABLE_ENTITY, why),
                UploadError::Full => (
                    StatusCode::INSUFFICIENT_STORAGE,
                    "too many documents are stored; try again later".to_owned(),
                ),
            };
            (status, msg).into_response()
        }
    }
}

/// `DELETE /documents/{id}`.
async fn delete_document(
    State(server): State<Server>,
    headers: HeaderMap,
    UrlPath(id): UrlPath<String>,
) -> Response {
    let (user, _) = match server.authenticate(&headers).await {
        Ok(found) => found,
        Err(r) => return r,
    };
    if server.documents.remove(user.id, &id) {
        StatusCode::NO_CONTENT.into_response()
    } else {
        (StatusCode::NOT_FOUND, "no such document").into_response()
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
    let (user, _) = match server.authenticate(&headers).await {
        Ok(found) => found,
        Err(r) => return r,
    };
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
            Connection::new(server, user).serve(socket).await;
        })
}

/// An open conversation.
struct Open {
    session: Session,
    /// Runs the agent's cleanup and removes `files`.
    close: Option<BoxFuture<'static, ()>>,
    /// Where attached documents are written for uploading.
    files: PathBuf,
}

/// One WebSocket connection's state.
struct Connection {
    server: Server,
    user: User,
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
    fn new(server: Server, user: User) -> Self {
        Self {
            server,
            user,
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
            ClientMsg::Message {
                text,
                documents,
                approve,
            } => self.message(text, &documents, approve),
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
        let files =
            std::env::temp_dir().join(format!("bonko-files-{}", uuid::Uuid::new_v4().simple()));
        if let Err(e) = std::fs::create_dir_all(&files) {
            tracing::error!("creating {}: {e}", files.display());
            return ServerMsg::error("agent_unavailable", "could not create the file folder");
        }
        let env = ConversationEnv {
            files: files.clone(),
        };
        let SessionAgent { agent, close } = match (self.server.factory)(graph, &env) {
            Ok(agent) => agent,
            Err(e) => {
                let _ = std::fs::remove_dir_all(&files);
                tracing::error!("building the agent for {graph_id}: {e:#}");
                return ServerMsg::error("agent_unavailable", format!("{e:#}"));
            }
        };
        let dir = files.clone();
        let close = Some(
            async move {
                if let Some(close) = close {
                    close.await;
                }
                let _ = tokio::fs::remove_dir_all(dir).await;
            }
            .boxed(),
        );
        let creating = self.server.creation_graph.as_deref() == Some(graph_id);
        let agent = match self.with_company(agent, creating).build() {
            Ok(agent) => agent,
            Err(e) => {
                if let Some(close) = close {
                    tokio::spawn(close);
                }
                tracing::error!("building the agent for {graph_id}: {e}");
                return ServerMsg::error("agent_unavailable", e.to_string());
            }
        };
        let company = match self.server.accounts.company(self.user.id) {
            Ok(company) => company,
            Err(e) => {
                tracing::warn!("reading {}'s company: {e}", self.user.username);
                CompanyProfile::default()
            }
        };
        // The earlier conversation's cleanup runs in the background.
        if let Some(close) = self.open.take().and_then(|o| o.close) {
            tokio::spawn(close);
        }
        self.open = Some(Open {
            session: agent.session(),
            close,
            files,
        });
        ServerMsg::Ready {
            graph: graph_id.to_owned(),
            spec: graph.spec().clone(),
            protocol: PROTOCOL_VERSION,
            company,
        }
    }

    /// `agent` with the user's company profile shown before every model
    /// call, and the tool that saves it.
    fn with_company(&self, agent: GraphAgentBuilder, creating: bool) -> GraphAgentBuilder {
        let accounts = self.server.accounts.clone();
        let user = self.user.id;
        let agent = match &self.server.gmail {
            Some(gmail) => agent.global_tool(gmail::Mailbox::new(gmail.clone(), user)),
            None => agent,
        };
        agent
            .global_tool(UpdateCompanyProfile::new(accounts.clone(), user))
            .context(move || {
                let accounts = accounts.clone();
                Box::pin(async move {
                    match blocking(move || accounts.company(user)).await {
                        Ok(profile) => Some(render_context(&profile, creating)),
                        Err(e) => {
                            tracing::warn!("reading the company of user {user}: {e}");
                            None
                        }
                    }
                })
            })
    }

    fn message(&mut self, text: String, documents: &[String], approve: bool) -> ServerMsg {
        let Some(open) = &self.open else {
            return ServerMsg::error("not_started", "send `start` with a graph first");
        };
        if self.run.is_some() {
            return ServerMsg::error("busy", "a run is in progress; wait for it or cancel it");
        }
        if text.trim().is_empty() {
            return ServerMsg::error("bad_message", "the message is empty");
        }
        let docs = match self.server.documents.get_all(self.user.id, documents) {
            Ok(docs) => docs,
            Err(id) => {
                return ServerMsg::error(
                    "unknown_document",
                    format!("no document `{id}`; it may have expired, upload it again"),
                );
            }
        };
        let pending = open.session.pending_question();
        if approve && !pending.as_ref().is_some_and(|q| q.confirm) {
            return ServerMsg::error(
                "nothing_to_approve",
                "the agent is not waiting for a confirmation; send the message without `approve`",
            );
        }
        for doc in &docs {
            if let Err(e) = std::fs::write(open.files.join(&doc.name), doc.file()) {
                tracing::warn!("writing {} for upload: {e}", doc.name);
            }
        }
        let follow_up = open.session.is_follow_up();
        let answer = pending.is_some();
        let prompt = message_with(&text, &docs);
        let stream = if approve {
            match open.session.approve(prompt) {
                Ok(stream) => stream,
                Err(e) => return ServerMsg::error("nothing_to_approve", e.to_string()),
            }
        } else {
            open.session.send(prompt)
        };
        self.runs += 1;
        self.run = Some((self.runs, stream));
        ServerMsg::RunStarted {
            run: self.runs,
            follow_up,
            answer,
        }
    }

    fn on_run_item(&mut self, run: u64, item: Option<RunItem>) -> Vec<String> {
        match item {
            Some(RunItem::Event(event)) => {
                let mut frames = vec![event_frame(run, &event).to_string()];
                if let RunEvent::ToolEnd { name, ok: true, .. } = &event
                    && name == UPDATE_COMPANY_PROFILE
                {
                    match self.server.accounts.company(self.user.id) {
                        Ok(company) => {
                            frames.push(json(&ServerMsg::CompanyUpdated { run, company }))
                        }
                        Err(e) => tracing::warn!("reading the saved company: {e}"),
                    }
                }
                frames
            }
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
