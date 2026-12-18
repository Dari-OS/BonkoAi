//! The WebSocket API against a scripted model.

use std::collections::{BTreeMap, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use bonko_agent::bonko_graph::Graph;
use bonko_agent::{GraphAgent, GraphRouter};
use bonko_server::accounts::Accounts;
use bonko_server::{ConversationEnv, Server};
use futures::{SinkExt, StreamExt, stream};
use rig_agent::completion::{CompletionRequest, CompletionResponse, Usage};
use rig_core::driver::{Exchange, Model, Opened, Opening, Transport};
use rig_core::error::ProviderError;
use rig_core::message::{AssistantContent, Origin, ToolCall, ToolFunction, ToolName};
use rig_core::test_utils::{MockFrame, MockScript};
use serde_json::{Value, json};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

/// A reply, or `None` for a model call that never answers.
type Reply = Option<AssistantContent>;

#[derive(Clone, Default)]
struct Scripted {
    replies: Arc<Mutex<VecDeque<Reply>>>,
    /// Every request the model got, as `Debug` text.
    seen: Arc<Mutex<Vec<String>>>,
}

impl Scripted {
    fn new(replies: Vec<Reply>) -> Self {
        Self {
            replies: Arc::new(Mutex::new(replies.into())),
            seen: Arc::default(),
        }
    }
}

impl Transport<MockScript> for Scripted {
    fn send(&self, request: CompletionRequest, _exchange: Exchange) -> Opening<MockFrame> {
        self.seen.lock().unwrap().push(format!("{request:?}"));
        let Some(reply) = self.replies.lock().unwrap().pop_front() else {
            return Opening::failed(ProviderError::Provider("script ran out of replies".into()));
        };
        let Some(reply) = reply else {
            return Opening::ready(Opened::new(stream::pending()));
        };
        let response = CompletionResponse::new(
            vec![reply],
            Usage::new().total_tokens(1),
            Origin::new("test", "scripted", ""),
            Value::Null,
        );
        Opening::ready(Opened::new(stream::iter([Ok(MockFrame::Response(
            Box::new(response),
        ))])))
    }
}

fn call(id: &str, tool: &str, args: Value) -> Reply {
    Some(AssistantContent::ToolCall(ToolCall::from_wire(
        id,
        ToolFunction::new(ToolName::new(tool).unwrap(), args),
    )))
}

fn text(t: &str) -> Reply {
    Some(AssistantContent::text(t))
}

fn graph() -> Graph {
    Graph::from_json(
        &json!({
            "start": "gather",
            "steps": {
                "gather": {
                    "title": "Gather",
                    "instructions": "Collect the facts.",
                    "tools": [],
                    "next": [{ "to": "answer", "when": "you have the facts" }]
                },
                "answer": { "title": "Answer", "instructions": "Write it.", "tools": [] }
            }
        })
        .to_string(),
    )
    .unwrap()
}

async fn serve(replies: Vec<Reply>, origins: Vec<String>) -> String {
    serve_scripted(Scripted::new(replies), origins).await
}

/// Serves graphs `demo` (which founds the company) and `other`, both
/// [`graph`].
async fn serve_scripted(script: Scripted, origins: Vec<String>) -> String {
    serve_full(script, origins).await.0
}

/// As [`serve_scripted`], also returning each conversation's file folder.
async fn serve_full(script: Scripted, origins: Vec<String>) -> (String, Arc<Mutex<Vec<PathBuf>>>) {
    let graphs = BTreeMap::from([("demo".to_owned(), graph()), ("other".to_owned(), graph())]);
    let accounts = Accounts::in_memory().unwrap();
    let dirs: Arc<Mutex<Vec<PathBuf>>> = Arc::default();
    let seen = dirs.clone();
    let router = GraphRouter::new(
        Model::new(MockScript::new("scripted"), script.clone()),
        &graphs,
    );
    let app = Server::new(graphs, accounts, move |g: &Graph, env: &ConversationEnv| {
        seen.lock().unwrap().push(env.files.clone());
        let model = Model::new(MockScript::new("scripted"), script.clone());
        Ok(GraphAgent::builder(model, g.clone()).into())
    })
    .creation_graph("demo")
    .graph_router(router)
    .allowed_origins(origins)
    .router();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (format!("127.0.0.1:{}", addr.port()), dirs)
}

struct Client(WebSocketStream<MaybeTlsStream<TcpStream>>);

/// Registers `name` and returns the session token.
async fn register(addr: &str, name: &str) -> String {
    let body = json!({ "username": name, "password": "a long password" }).to_string();
    let resp = http(addr, "POST", "/auth/register", "", body.as_bytes()).await;
    assert!(resp.starts_with("HTTP/1.1 201"), "{resp}");
    body_json(&resp)["token"].as_str().unwrap().to_owned()
}

/// The header line that sends `token`.
fn auth(token: &str) -> String {
    format!("Authorization: Bearer {token}\r\n")
}

impl Client {
    /// Connects as the holder of `token`.
    async fn connect(addr: &str, token: &str) -> Self {
        let mut req = format!("ws://{addr}/ws").into_client_request().unwrap();
        req.headers_mut()
            .insert("authorization", format!("Bearer {token}").parse().unwrap());
        let (ws, _) = tokio_tungstenite::connect_async(req).await.unwrap();
        Self(ws)
    }

    async fn send(&mut self, frame: Value) {
        self.0
            .send(Message::Text(frame.to_string().into()))
            .await
            .unwrap();
    }

    async fn recv(&mut self) -> Value {
        loop {
            let msg = tokio::time::timeout(Duration::from_secs(5), self.0.next())
                .await
                .expect("a frame within 5 s")
                .unwrap()
                .unwrap();
            if let Message::Text(t) = msg {
                return serde_json::from_str(&t).unwrap();
            }
        }
    }

    /// Frames until one of type `until`, inclusive.
    async fn until(&mut self, until: &str) -> Vec<Value> {
        let mut frames = Vec::new();
        loop {
            let f = self.recv().await;
            let done = f["type"] == until;
            frames.push(f);
            if done {
                return frames;
            }
        }
    }
}

fn types(frames: &[Value]) -> Vec<&str> {
    frames
        .iter()
        .map(|f| f["type"].as_str().unwrap())
        .filter(|t| *t != "text_delta")
        .collect()
}

#[tokio::test]
async fn run_then_follow_ups() {
    let addr = serve(
        vec![
            call("1", "next_step", json!({ "to": "answer" })),
            text("It is 42."),
            text("Yes, even."),
            call("2", "reenter_step", json!({ "to": "gather" })),
            call("3", "next_step", json!({ "to": "answer" })),
            text("Now 43."),
        ],
        Vec::new(),
    )
    .await;
    let token = register(&addr, "ada").await;
    let mut c = Client::connect(&addr, &token).await;

    c.send(json!({ "type": "start", "graph": "demo" })).await;
    let ready = c.recv().await;
    assert_eq!(ready["type"], "ready");
    assert_eq!(ready["spec"]["start"], "gather");
    assert_eq!(ready["protocol"], 5);
    assert_eq!(ready["company"]["name"], Value::Null);

    // A first run walks the graph.
    c.send(json!({ "type": "message", "text": "What is it?" }))
        .await;
    let frames = c.until("run_finished").await;
    assert_eq!(
        types(&frames),
        [
            "run_started",
            "step",
            "tool_start",
            "tool_end",
            "step",
            "run_finished"
        ]
    );
    assert_eq!(frames[0]["follow_up"], false);
    assert_eq!(frames[1]["id"], "gather");
    assert!(frames.iter().skip(1).all(|f| f["run"] == 1));
    let done = frames.last().unwrap();
    assert_eq!(done["answer"], "It is 42.");
    assert_eq!(done["path"], json!(["gather", "answer"]));
    assert_eq!(done["reentered"], Value::Null);

    // A follow-up answered from context.
    c.send(json!({ "type": "message", "text": "Is it even?" }))
        .await;
    let frames = c.until("run_finished").await;
    assert_eq!(types(&frames), ["run_started", "run_finished"]);
    assert_eq!(frames[0]["follow_up"], true);
    let done = frames.last().unwrap();
    assert_eq!(done["answer"], "Yes, even.");
    assert_eq!(done["reentered"], Value::Null);

    // A follow-up that goes back into the graph.
    c.send(json!({ "type": "message", "text": "It changed." }))
        .await;
    let frames = c.until("run_finished").await;
    let done = frames.last().unwrap();
    assert_eq!(done["run"], 3);
    assert_eq!(done["answer"], "Now 43.");
    assert_eq!(done["reentered"], "gather");
    assert_eq!(
        done["path"],
        json!(["gather", "answer", "gather", "answer"])
    );
    let steps: Vec<&Value> = frames
        .iter()
        .filter(|f| f["type"] == "step")
        .map(|f| &f["id"])
        .collect();
    assert_eq!(steps, [&json!("gather"), &json!("answer")]);
}

#[tokio::test]
async fn a_question_pauses_the_run_and_the_answer_resumes_it() {
    let addr = serve(
        vec![
            call("1", "ask_user", json!({ "question": "Which city?" })),
            call("2", "next_step", json!({ "to": "answer" })),
            text("Vienna."),
        ],
        Vec::new(),
    )
    .await;
    let token = register(&addr, "ada").await;
    let mut c = Client::connect(&addr, &token).await;
    c.send(json!({ "type": "start", "graph": "demo" })).await;
    c.until("ready").await;

    c.send(json!({ "type": "message", "text": "Plan it." }))
        .await;
    let frames = c.until("run_paused").await;
    assert_eq!(
        types(&frames),
        [
            "run_started",
            "step",
            "tool_start",
            "tool_end",
            "run_paused"
        ]
    );
    assert_eq!(frames[0]["answer"], false);
    let paused = frames.last().unwrap();
    assert_eq!(paused["question"], "Which city?");
    assert_eq!(paused["path"], json!(["gather"]));

    c.send(json!({ "type": "message", "text": "Vienna" })).await;
    let frames = c.until("run_finished").await;
    assert_eq!(frames[0]["type"], "run_started");
    assert_eq!(frames[0]["answer"], true);
    assert_eq!(frames[0]["follow_up"], false);
    assert_eq!(frames[1]["type"], "step");
    assert_eq!(frames[1]["id"], "gather");
    let done = frames.last().unwrap();
    assert_eq!(done["answer"], "Vienna.");
    assert_eq!(done["path"], json!(["gather", "answer"]));
}

#[tokio::test]
async fn confirmations_are_approved_explicitly_and_files_wait_for_upload() {
    let script = Scripted::new(vec![
        call(
            "1",
            "ask_user",
            json!({ "question": "Upload vertrag.pdf?", "confirm": true }),
        ),
        call("2", "ask_user", json!({ "question": "Please log in." })),
        call("3", "next_step", json!({ "to": "answer" })),
        text("Uploaded."),
    ]);
    let (addr, dirs) = serve_full(script, Vec::new()).await;
    let token = register(&addr, "ada").await;
    let up = http(
        &addr,
        "POST",
        "/documents?name=vertrag.txt",
        &auth(&token),
        b"Vertrag",
    )
    .await;
    let id = body_json(&up)["id"].as_str().unwrap().to_owned();

    let mut c = Client::connect(&addr, &token).await;
    c.send(json!({ "type": "start", "graph": "demo" })).await;
    c.until("ready").await;
    let dir = dirs.lock().unwrap().last().unwrap().clone();
    assert!(dir.is_dir());

    // Nothing to approve yet.
    c.send(json!({ "type": "message", "text": "ja", "approve": true }))
        .await;
    assert_eq!(c.recv().await["code"], "nothing_to_approve");

    c.send(json!({ "type": "message", "text": "Lade den Vertrag hoch.", "documents": [id] }))
        .await;
    let paused = c.until("run_paused").await.pop().unwrap();
    assert_eq!(paused["confirm"], true);
    assert_eq!(
        std::fs::read(dir.join("vertrag.txt")).unwrap(),
        b"Vertrag",
        "attached files wait in the conversation's folder"
    );

    c.send(json!({ "type": "message", "text": "Ja.", "approve": true }))
        .await;
    let frames = c.until("run_paused").await;
    assert_eq!(frames[0]["answer"], true);
    assert_eq!(frames.last().unwrap()["confirm"], false);

    // A plain question can't be approved.
    c.send(json!({ "type": "message", "text": "fertig", "approve": true }))
        .await;
    assert_eq!(c.recv().await["code"], "nothing_to_approve");
    c.send(json!({ "type": "message", "text": "fertig" })).await;
    let done = c.until("run_finished").await.pop().unwrap();
    assert_eq!(done["answer"], "Uploaded.");

    // Another conversation gets a new folder; the old one goes.
    c.send(json!({ "type": "start", "graph": "other" })).await;
    c.until("ready").await;
    for _ in 0..50 {
        if !dir.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(!dir.exists(), "the folder is removed with its conversation");
}

#[tokio::test]
async fn protocol_errors_keep_the_socket_open() {
    let addr = serve(vec![None], Vec::new()).await;
    let token = register(&addr, "ada").await;
    let mut c = Client::connect(&addr, &token).await;

    c.send(json!({ "type": "message", "text": "hi" })).await;
    assert_eq!(c.recv().await["code"], "not_started");
    c.send(json!({ "type": "start", "graph": "nope" })).await;
    assert_eq!(c.recv().await["code"], "unknown_graph");
    c.send(json!({ "type": "dance" })).await;
    assert_eq!(c.recv().await["code"], "bad_message");
    c.send(json!({ "type": "cancel" })).await;
    assert_eq!(c.recv().await["code"], "idle");

    // A run whose model never answers: busy, then cancelled.
    c.send(json!({ "type": "start", "graph": "demo" })).await;
    assert_eq!(c.recv().await["type"], "ready");
    c.send(json!({ "type": "message", "text": "go" })).await;
    let started = c.until("run_started").await;
    assert_eq!(started.last().unwrap()["run"], 1);
    c.send(json!({ "type": "message", "text": "again" })).await;
    assert_eq!(c.until("error").await.last().unwrap()["code"], "busy");
    c.send(json!({ "type": "cancel" })).await;
    let failed = c.until("run_failed").await;
    assert_eq!(failed.last().unwrap()["code"], "cancelled");
    assert_eq!(failed.last().unwrap()["resumable"], false);

    // Still usable: the script is spent, so the model fails.
    c.send(json!({ "type": "message", "text": "go" })).await;
    let failed = c.until("run_failed").await;
    assert_eq!(failed.last().unwrap()["code"], "model");
    assert_eq!(failed.last().unwrap()["resumable"], false);
}

#[tokio::test]
async fn foreign_origin_is_refused() {
    let addr = serve(Vec::new(), Vec::new()).await;
    let mut req = format!("ws://{addr}/ws").into_client_request().unwrap();
    req.headers_mut()
        .insert("origin", "https://evil.example".parse().unwrap());
    let err = tokio_tungstenite::connect_async(req).await.unwrap_err();
    match err {
        tokio_tungstenite::tungstenite::Error::Http(resp) => {
            assert_eq!(resp.status(), 403)
        }
        other => panic!("{other}"),
    }

    let token = register(&addr, "ada").await;
    let mut req = format!("ws://{addr}/ws").into_client_request().unwrap();
    req.headers_mut()
        .insert("origin", "http://localhost:5173".parse().unwrap());
    req.headers_mut()
        .insert("cookie", format!("bonko_session={token}").parse().unwrap());
    tokio_tungstenite::connect_async(req).await.unwrap();
}

#[tokio::test]
async fn configured_origins_replace_loopback() {
    let addr = serve(Vec::new(), vec!["https://app.example".to_owned()]).await;
    let token = register(&addr, "ada").await;
    let mut req = format!("ws://{addr}/ws").into_client_request().unwrap();
    req.headers_mut()
        .insert("origin", "https://app.example".parse().unwrap());
    req.headers_mut()
        .insert("authorization", format!("Bearer {token}").parse().unwrap());
    tokio_tungstenite::connect_async(req).await.unwrap();
}

#[tokio::test]
async fn http_routes() {
    let addr = serve(Vec::new(), Vec::new()).await;
    let get = |path: &str| {
        let addr = addr.clone();
        let path = path.to_owned();
        async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let mut s = TcpStream::connect(&addr).await.unwrap();
            s.write_all(
                format!("GET {path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n").as_bytes(),
            )
            .await
            .unwrap();
            let mut out = String::new();
            s.read_to_string(&mut out).await.unwrap();
            out
        }
    };
    assert!(get("/health").await.ends_with("ok"));
    let graphs = get("/graphs").await;
    assert!(graphs.contains(r#""id":"demo""#), "{graphs}");
    assert!(graphs.contains(r#""title":"Gather""#), "{graphs}");
    assert!(get("/graphs/demo").await.contains(r#""start":"gather""#));
    assert!(get("/graphs/nope").await.starts_with("HTTP/1.1 404"));
}

/// A raw HTTP/1.1 request; the whole response.
async fn http(addr: &str, method: &str, path: &str, headers: &str, body: &[u8]) -> String {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut s = TcpStream::connect(addr).await.unwrap();
    let head = format!(
        "{method} {path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n{headers}Content-Length: {}\r\n\r\n",
        body.len()
    );
    s.write_all(head.as_bytes()).await.unwrap();
    s.write_all(body).await.unwrap();
    let mut out = String::new();
    s.read_to_string(&mut out).await.unwrap();
    out
}

fn body_json(response: &str) -> Value {
    serde_json::from_str(response.split_once("\r\n\r\n").unwrap().1).unwrap()
}

#[tokio::test]
async fn uploaded_documents_reach_the_model() {
    let script = Scripted::new(vec![
        call("1", "next_step", json!({ "to": "answer" })),
        text("It says hello."),
    ]);
    let addr = serve_scripted(script.clone(), Vec::new()).await;
    let token = register(&addr, "ada").await;

    let up = http(
        &addr,
        "POST",
        "/documents?name=notes%2Fgreeting.txt",
        &auth(&token),
        "hello from the file".as_bytes(),
    )
    .await;
    assert!(up.starts_with("HTTP/1.1 201"), "{up}");
    let up = body_json(&up);
    assert_eq!(up["name"], "greeting.txt");
    assert_eq!(up["bytes"], 19);
    let id = up["id"].as_str().unwrap().to_owned();

    // Another user can neither attach nor delete it.
    let bob = register(&addr, "bob").await;
    let mut c = Client::connect(&addr, &bob).await;
    c.send(json!({ "type": "start", "graph": "demo" })).await;
    assert_eq!(c.recv().await["type"], "ready");
    c.send(json!({ "type": "message", "text": "What does it say?", "documents": [id] }))
        .await;
    assert_eq!(c.recv().await["code"], "unknown_document");
    let theirs = http(
        &addr,
        "DELETE",
        &format!("/documents/{id}"),
        &auth(&bob),
        b"",
    )
    .await;
    assert!(theirs.starts_with("HTTP/1.1 404"), "{theirs}");

    let mut c = Client::connect(&addr, &token).await;
    c.send(json!({ "type": "start", "graph": "demo" })).await;
    assert_eq!(c.recv().await["type"], "ready");

    c.send(json!({ "type": "message", "text": "What does it say?", "documents": ["doc_nope"] }))
        .await;
    let err = c.recv().await;
    assert_eq!(err["code"], "unknown_document", "{err}");

    c.send(json!({ "type": "message", "text": "What does it say?", "documents": [id] }))
        .await;
    let frames = c.until("run_finished").await;
    assert_eq!(frames.last().unwrap()["answer"], "It says hello.");
    let first = script.seen.lock().unwrap()[0].clone();
    assert!(first.contains("hello from the file"), "{first}");
    assert!(first.contains("greeting.txt"), "{first}");

    let gone = http(
        &addr,
        "DELETE",
        &format!("/documents/{id}"),
        &auth(&token),
        b"",
    )
    .await;
    assert!(gone.starts_with("HTTP/1.1 204"), "{gone}");
    let again = http(
        &addr,
        "DELETE",
        &format!("/documents/{id}"),
        &auth(&token),
        b"",
    )
    .await;
    assert!(again.starts_with("HTTP/1.1 404"), "{again}");
}

#[tokio::test]
async fn bad_uploads_are_refused() {
    let addr = serve(Vec::new(), Vec::new()).await;
    let anon = http(&addr, "POST", "/documents?name=a", "", b"x").await;
    assert!(anon.starts_with("HTTP/1.1 401"), "{anon}");
    let token = register(&addr, "ada").await;
    let me = auth(&token);
    let empty = http(&addr, "POST", "/documents?name=a", &me, b"").await;
    assert!(empty.starts_with("HTTP/1.1 400"), "{empty}");
    let binary = http(&addr, "POST", "/documents?name=a", &me, &[0xff, 0x00, 0xfe]).await;
    assert!(binary.starts_with("HTTP/1.1 415"), "{binary}");
    let big = vec![b'a'; 1024 * 1024 + 1];
    let big = http(&addr, "POST", "/documents?name=a", &me, &big).await;
    assert!(big.starts_with("HTTP/1.1 413"), "{big}");
    let foreign = http(
        &addr,
        "POST",
        "/documents?name=a",
        &format!("Origin: https://evil.example\r\n{me}"),
        b"x",
    )
    .await;
    assert!(foreign.starts_with("HTTP/1.1 403"), "{foreign}");
}

#[tokio::test]
async fn uploaded_images_reach_the_model_as_images() {
    let script = Scripted::new(vec![
        call("1", "next_step", json!({ "to": "answer" })),
        text("A red square."),
    ]);
    let addr = serve_scripted(script.clone(), Vec::new()).await;
    let token = register(&addr, "ada").await;

    let png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR-rest-of-image";
    let up = http(
        &addr,
        "POST",
        "/documents?name=square.png",
        &auth(&token),
        png,
    )
    .await;
    assert!(up.starts_with("HTTP/1.1 201"), "{up}");
    let up = body_json(&up);
    assert_eq!(up["format"], "image");
    assert_eq!(up["bytes"], png.len());
    let gif = http(
        &addr,
        "POST",
        "/documents?name=a.gif",
        &auth(&token),
        b"GIF89a....",
    )
    .await;
    assert!(gif.starts_with("HTTP/1.1 415"), "{gif}");

    let mut c = Client::connect(&addr, &token).await;
    c.send(json!({ "type": "start", "graph": "demo" })).await;
    assert_eq!(c.recv().await["type"], "ready");
    c.send(json!({ "type": "message", "text": "What is it?", "documents": [up["id"]] }))
        .await;
    let frames = c.until("run_finished").await;
    assert_eq!(frames.last().unwrap()["answer"], "A red square.");

    let first = script.seen.lock().unwrap()[0].clone();
    assert!(first.contains("Image(Image"), "{first}");
    assert!(first.contains("PNG"), "{first}");
    assert!(first.contains("square.png"), "{first}");
}

fn status(response: &str) -> u16 {
    response[9..12].parse().unwrap()
}

#[tokio::test]
async fn accounts_over_http() {
    let addr = serve(Vec::new(), Vec::new()).await;
    let creds = |name: &str, pw: &str| json!({ "username": name, "password": pw }).to_string();

    // Nothing but health and graphs without a login.
    for (method, path) in [
        ("GET", "/me"),
        ("GET", "/me/company"),
        ("POST", "/auth/logout"),
    ] {
        let resp = http(&addr, method, path, "", b"").await;
        assert_eq!(status(&resp), 401, "{path}: {resp}");
    }
    let bearer = |token: &str| {
        let mut req = format!("ws://{addr}/ws").into_client_request().unwrap();
        req.headers_mut()
            .insert("authorization", format!("Bearer {token}").parse().unwrap());
        req
    };
    match tokio_tungstenite::connect_async(bearer("made-up")).await {
        Err(tokio_tungstenite::tungstenite::Error::Http(resp)) => assert_eq!(resp.status(), 401),
        other => panic!("{:?}", other.map(|_| ())),
    }
    let graphs = body_json(&http(&addr, "GET", "/graphs", "", b"").await);
    assert_eq!(graphs[0]["id"], "demo");
    assert_eq!(graphs[0]["creates_company"], true);
    assert_eq!(graphs[1]["creates_company"], false);

    let reg = http(
        &addr,
        "POST",
        "/auth/register",
        "",
        creds("Ada", "a long password").as_bytes(),
    )
    .await;
    assert_eq!(status(&reg), 201, "{reg}");
    assert!(reg.contains("set-cookie: bonko_session="), "{reg}");
    assert!(reg.contains("HttpOnly; SameSite=Strict"), "{reg}");
    let token = body_json(&reg)["token"].as_str().unwrap().to_owned();

    for (body, code, want) in [
        (creds("ada", "another password"), 409, "username_taken"),
        (creds("x", "a long password"), 400, "invalid_username"),
        (creds("eve", "short"), 400, "invalid_password"),
        ("{\"username\": \"eve\"}".to_owned(), 400, "bad_request"),
    ] {
        let resp = http(&addr, "POST", "/auth/register", "", body.as_bytes()).await;
        assert_eq!(status(&resp), code, "{resp}");
        assert_eq!(body_json(&resp)["code"], want);
    }
    let wrong = http(
        &addr,
        "POST",
        "/auth/login",
        "",
        creds("ada", "wrong password").as_bytes(),
    )
    .await;
    assert_eq!(status(&wrong), 401);
    assert_eq!(body_json(&wrong)["code"], "wrong_credentials");
    let login = http(
        &addr,
        "POST",
        "/auth/login",
        "",
        creds("ADA", "a long password").as_bytes(),
    )
    .await;
    assert_eq!(status(&login), 200, "{login}");
    let second = body_json(&login)["token"].as_str().unwrap().to_owned();

    // The session cookie works as well as the header.
    let me = body_json(
        &http(
            &addr,
            "GET",
            "/me",
            &format!("Cookie: theme=dark; bonko_session={token}\r\n"),
            b"",
        )
        .await,
    );
    assert_eq!(me["user"]["username"], "Ada");
    assert_eq!(me["creation_graph"], "demo");
    assert_eq!(me["company"]["name"], Value::Null);

    // Fill the profile by hand: a patch, then a replacement.
    let patch = json!({ "name": "Alpha Webdesign", "small_business": true }).to_string();
    let resp = http(
        &addr,
        "PATCH",
        "/me/company",
        &auth(&token),
        patch.as_bytes(),
    )
    .await;
    assert_eq!(status(&resp), 200, "{resp}");
    let resp = http(
        &addr,
        "PATCH",
        "/me/company",
        &auth(&token),
        br#"{"state": "Wien"}"#,
    )
    .await;
    let company = body_json(&resp);
    assert_eq!(company["name"], "Alpha Webdesign");
    assert_eq!(company["state"], "Wien");
    assert_eq!(company["small_business"], true);
    let bad = http(
        &addr,
        "PATCH",
        "/me/company",
        &auth(&token),
        br#"{"colour": "red"}"#,
    )
    .await;
    assert_eq!(status(&bad), 422, "{bad}");
    assert_eq!(body_json(&bad)["code"], "invalid_profile");
    let put = json!({ "name": "Beta", "employees": 2 }).to_string();
    let resp = http(&addr, "PUT", "/me/company", &auth(&token), put.as_bytes()).await;
    assert_eq!(status(&resp), 200, "{resp}");
    let company = body_json(&http(&addr, "GET", "/me/company", &auth(&second), b"").await);
    assert_eq!(company["name"], "Beta");
    assert_eq!(company["employees"], 2);
    assert_eq!(company["state"], Value::Null);

    // Another user has their own profile.
    let bob = register(&addr, "bob").await;
    let theirs = body_json(&http(&addr, "GET", "/me/company", &auth(&bob), b"").await);
    assert_eq!(theirs["name"], Value::Null);

    // Logging out ends that session only.
    let out = http(&addr, "POST", "/auth/logout", &auth(&token), b"").await;
    assert_eq!(status(&out), 204, "{out}");
    assert!(out.contains("bonko_session=; Path=/"), "{out}");
    assert_eq!(
        status(&http(&addr, "GET", "/me", &auth(&token), b"").await),
        401
    );
    assert_eq!(
        status(&http(&addr, "GET", "/me", &auth(&second), b"").await),
        200
    );

    let foreign = http(
        &addr,
        "POST",
        "/auth/login",
        "Origin: https://evil.example\r\n",
        creds("ada", "a long password").as_bytes(),
    )
    .await;
    assert_eq!(status(&foreign), 403);
}

#[tokio::test]
async fn agent_saves_the_company_and_other_graphs_see_it() {
    let script = Scripted::new(vec![
        // The founding conversation saves what was settled.
        call(
            "1",
            "update_company_profile",
            json!({ "name": "Alpha Webdesign", "state": "Wien", "stage": "planned" }),
        ),
        call("2", "update_company_profile", json!({ "colour": "red" })),
        call("3", "next_step", json!({ "to": "answer" })),
        text("Founded."),
        // A later conversation on another graph.
        call("4", "next_step", json!({ "to": "answer" })),
        text("Hiring done."),
    ]);
    let addr = serve_scripted(script.clone(), Vec::new()).await;
    let token = register(&addr, "ada").await;

    let mut c = Client::connect(&addr, &token).await;
    c.send(json!({ "type": "start", "graph": "demo" })).await;
    assert_eq!(c.recv().await["company"]["name"], Value::Null);
    c.send(json!({ "type": "message", "text": "I want to found Alpha Webdesign in Wien." }))
        .await;
    let frames = c.until("run_finished").await;
    assert_eq!(
        types(&frames),
        [
            "run_started",
            "step",
            "tool_start",
            "tool_end",
            "company_updated",
            "tool_start",
            "tool_end",
            "tool_start",
            "tool_end",
            "step",
            "run_finished"
        ]
    );
    let updated = frames
        .iter()
        .find(|f| f["type"] == "company_updated")
        .unwrap();
    assert_eq!(updated["run"], 1);
    assert_eq!(updated["company"]["name"], "Alpha Webdesign");
    assert_eq!(updated["company"]["stage"], "planned");
    // The refused update was reported to the model and saved nothing.
    let refused = &frames[6];
    assert_eq!(refused["ok"], false, "{refused}");

    {
        let seen = script.seen.lock().unwrap();
        assert!(
            seen[0].contains("No facts about the user's company"),
            "{}",
            seen[0]
        );
        assert!(seen[0].contains("founds the company"));
        assert!(seen[0].contains("update_company_profile"));
        // Read again before the next call.
        assert!(seen[1].contains("(`name`): Alpha Webdesign"), "{}", seen[1]);
    }

    let company = body_json(&http(&addr, "GET", "/me/company", &auth(&token), b"").await);
    assert_eq!(company["state"], "Wien");

    // The user adds a fact by hand; another graph sees all of them.
    let resp = http(
        &addr,
        "PATCH",
        "/me/company",
        &auth(&token),
        br#"{"employees": 0}"#,
    )
    .await;
    assert_eq!(status(&resp), 200);
    let mut c = Client::connect(&addr, &token).await;
    c.send(json!({ "type": "start", "graph": "other" })).await;
    let ready = c.recv().await;
    assert_eq!(ready["company"]["name"], "Alpha Webdesign");
    c.send(json!({ "type": "message", "text": "I want to hire someone." }))
        .await;
    c.until("run_finished").await;
    let later = script.seen.lock().unwrap()[4].clone();
    assert!(later.contains("(`name`): Alpha Webdesign"), "{later}");
    assert!(later.contains("(`state`): Wien"), "{later}");
    assert!(later.contains("(`employees`): 0"), "{later}");
    assert!(
        later.contains("instead of asking for them again"),
        "{later}"
    );
    assert!(!later.contains("founds the company"), "{later}");

    // Another user's conversations know nothing of it.
    let bob = register(&addr, "bob").await;
    let mut c = Client::connect(&addr, &bob).await;
    c.send(json!({ "type": "start", "graph": "other" })).await;
    assert_eq!(c.recv().await["company"]["name"], Value::Null);
}

/// The router's decision: `choice` is a graph id, `stay` or `none`.
fn route(choice: &str, message: &str) -> Reply {
    call(
        "r",
        "submit",
        json!({ "choice": choice, "message": message }),
    )
}

#[tokio::test]
async fn auto_mode_founds_first_then_routes_each_new_question() {
    let script = Scripted::new(vec![
        // The founding graph runs without routing.
        call("1", "next_step", json!({ "to": "answer" })),
        text("Founded."),
        // A new matter: the router opens `other`.
        route("other", "Let's look at the other matter."),
        call("2", "next_step", json!({ "to": "answer" })),
        text("Other done."),
        // More on the same matter.
        route("stay", "More on that."),
        text("From context."),
        // Nothing fits.
        route("none", "I can only help with your business."),
        // A choice not on offer, twice.
        route("weather", "?"),
        route("weather", "?"),
    ]);
    let seen = script.seen.clone();
    let addr = serve_scripted(script, Vec::new()).await;
    let token = register(&addr, "ada").await;
    let mut c = Client::connect(&addr, &token).await;

    // No company yet: auto mode opens the founding graph at once.
    c.send(json!({ "type": "start" })).await;
    let ready = c.recv().await;
    assert_eq!(ready["type"], "ready");
    assert_eq!(ready["graph"], "demo");
    assert_eq!(ready["auto"], true);
    c.send(json!({ "type": "message", "text": "I want to found a business" }))
        .await;
    let frames = c.until("run_finished").await;
    assert_eq!(types(&frames)[..2], ["run_started", "step"]);
    assert_eq!(frames.last().unwrap()["answer"], "Founded.");
    assert_eq!(seen.lock().unwrap().len(), 2, "no routing call");

    // A new question is routed and opens another graph.
    c.send(json!({ "type": "message", "text": "Now the other thing" }))
        .await;
    let frames = c.until("run_finished").await;
    assert_eq!(
        types(&frames),
        [
            "run_started",
            "graph_chosen",
            "step",
            "tool_start",
            "tool_end",
            "step",
            "run_finished"
        ]
    );
    let chosen = &frames[1];
    assert_eq!(chosen["graph"], "other");
    assert_eq!(chosen["title"], "Gather");
    assert_eq!(chosen["spec"]["start"], "gather");
    assert_eq!(chosen["reason"], "Let's look at the other matter.");
    let done = frames.last().unwrap();
    assert_eq!(done["answer"], "Other done.");
    assert_eq!(done["path"], json!(["gather", "answer"]));
    {
        let seen = seen.lock().unwrap();
        // The router saw the graphs and the last exchange; the new graph
        // was shown it too.
        assert!(seen[2].contains("`demo`: Gather"), "{}", seen[2]);
        assert!(seen[2].contains("It walks graph `demo`"), "{}", seen[2]);
        assert!(seen[2].contains("Founded."), "{}", seen[2]);
        assert!(
            seen[3].contains("Earlier in this conversation"),
            "{}",
            seen[3]
        );
        assert!(seen[3].contains("Now the other thing"), "{}", seen[3]);
    }

    // A follow-up on the same matter stays.
    c.send(json!({ "type": "message", "text": "Why?" })).await;
    let frames = c.until("run_finished").await;
    assert_eq!(types(&frames), ["run_started", "run_finished"]);
    assert_eq!(frames[0]["follow_up"], true);
    assert_eq!(frames.last().unwrap()["answer"], "From context.");
    assert!(seen.lock().unwrap()[5].contains("It walks graph `other`"));

    // Nothing fits: the router answers itself.
    c.send(json!({ "type": "message", "text": "What's the weather?" }))
        .await;
    let frames = c.until("run_finished").await;
    assert_eq!(types(&frames), ["run_started", "run_finished"]);
    assert_eq!(
        frames.last().unwrap()["answer"],
        "I can only help with your business."
    );
    assert_eq!(frames.last().unwrap()["path"], json!(["gather", "answer"]));

    // No usable choice: the run fails, the connection stays.
    c.send(json!({ "type": "message", "text": "Weather!" }))
        .await;
    let frames = c.until("run_failed").await;
    assert_eq!(frames.last().unwrap()["code"], "routing");
    assert!(
        frames.last().unwrap()["message"]
            .as_str()
            .unwrap()
            .contains("weather")
    );
}

#[tokio::test]
async fn auto_mode_with_a_company_routes_the_first_message_without_founding() {
    let script = Scripted::new(vec![
        route("other", "On it."),
        call("1", "next_step", json!({ "to": "answer" })),
        text("Done."),
    ]);
    let seen = script.seen.clone();
    let addr = serve_scripted(script, Vec::new()).await;
    let token = register(&addr, "ada").await;
    let resp = http(
        &addr,
        "PATCH",
        "/me/company",
        &auth(&token),
        br#"{"name": "Alpha", "stage": "active"}"#,
    )
    .await;
    assert_eq!(status(&resp), 200, "{resp}");
    let mut c = Client::connect(&addr, &token).await;

    c.send(json!({ "type": "start" })).await;
    let ready = c.recv().await;
    assert_eq!(ready["graph"], Value::Null);
    assert_eq!(ready["spec"], Value::Null);
    assert_eq!(ready["auto"], true);
    assert_eq!(ready["company"]["name"], "Alpha");

    // Approving needs a pending confirmation, which a routed message has not.
    c.send(json!({ "type": "message", "text": "ja", "approve": true }))
        .await;
    assert_eq!(c.recv().await["code"], "nothing_to_approve");

    c.send(json!({ "type": "message", "text": "Help me hire" }))
        .await;
    let frames = c.until("run_finished").await;
    assert_eq!(frames[0]["follow_up"], false);
    assert_eq!(frames[1]["graph"], "other");
    assert_eq!(frames.last().unwrap()["answer"], "Done.");
    // The company is founded, so the founding graph is not offered; the
    // first graph gets the message as it is.
    {
        let seen = seen.lock().unwrap();
        assert!(!seen[0].contains("`demo`"), "{}", seen[0]);
        assert!(seen[0].contains("`other`"), "{}", seen[0]);
        assert!(!seen[1].contains("Earlier in this conversation"));
    }

    // A `start` with a graph still opens it, outside auto mode.
    c.send(json!({ "type": "start", "graph": "demo" })).await;
    let ready = c.recv().await;
    assert_eq!(ready["graph"], "demo");
    assert_eq!(ready["auto"], false);
}

#[tokio::test]
async fn cors_preflight_and_requested_documents_on_run_paused() {
    let addr = serve(
        vec![
            call(
                "1",
                "ask_user",
                json!({
                    "question": "Bitte Gewerbeschein hochladen.",
                    "documents": ["Gewerbeschein (PDF oder Foto)"]
                }),
            ),
            call("2", "ask_user", json!({ "question": "Noch eine Frage?" })),
        ],
        Vec::new(),
    )
    .await;

    let ok_preflight = http(
        &addr,
        "OPTIONS",
        "/me/company",
        "Origin: http://localhost:5173\r\n",
        b"",
    )
    .await;
    assert_eq!(status(&ok_preflight), 204, "{ok_preflight}");
    assert!(
        ok_preflight
            .to_ascii_lowercase()
            .contains("access-control-allow-origin: http://localhost:5173\r\n"),
        "{ok_preflight}"
    );
    assert!(
        ok_preflight
            .to_ascii_lowercase()
            .contains("access-control-allow-credentials: true\r\n"),
        "{ok_preflight}"
    );

    let bad_preflight = http(
        &addr,
        "OPTIONS",
        "/me/company",
        "Origin: https://evil.example\r\n",
        b"",
    )
    .await;
    assert_eq!(status(&bad_preflight), 403, "{bad_preflight}");

    let token = register(&addr, "ada").await;
    let mut c = Client::connect(&addr, &token).await;
    c.send(json!({ "type": "start", "graph": "demo" })).await;
    c.until("ready").await;

    c.send(json!({ "type": "message", "text": "Start" })).await;
    let frames = c.until("run_paused").await;
    let paused = frames.last().unwrap();
    assert_eq!(
        paused["requested_documents"],
        json!(["Gewerbeschein (PDF oder Foto)"])
    );

    c.send(json!({ "type": "message", "text": "Done" })).await;
    let frames = c.until("run_paused").await;
    let paused_plain = frames.last().unwrap();
    assert!(paused_plain.get("requested_documents").is_none());
}

#[tokio::test]
async fn a_run_out_of_budget_is_resumed() {
    let script = Scripted::new(vec![
        call("1", "update_company_profile", json!({ "name": "Gamma" })),
        // Budget of one model call spent: the run stops before this one.
        call("2", "next_step", json!({ "to": "answer" })),
        text("Done."),
    ]);
    let graphs = BTreeMap::from([("demo".to_owned(), graph())]);
    let model_script = script.clone();
    let app = Server::new(
        graphs,
        Accounts::in_memory().unwrap(),
        move |g: &Graph, _: &ConversationEnv| {
            let model = Model::new(MockScript::new("scripted"), model_script.clone());
            Ok(GraphAgent::builder(model, g.clone()).max_turns(1).into())
        },
    )
    .router();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = format!("127.0.0.1:{}", listener.local_addr().unwrap().port());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let token = register(&addr, "ada").await;
    let mut c = Client::connect(&addr, &token).await;
    c.send(json!({ "type": "start", "graph": "demo" })).await;
    assert_eq!(c.recv().await["type"], "ready");

    c.send(json!({ "type": "message", "text": "go" })).await;
    let failed = c.until("run_failed").await;
    let failed = failed.last().unwrap();
    assert_eq!(failed["code"], "max_turns");
    assert_eq!(failed["resumable"], true);

    c.send(json!({ "type": "message", "text": "continue" }))
        .await;
    let frames = c.until("run_failed").await;
    let started = &frames[0];
    assert_eq!(started["resuming"], true, "{started}");
    assert_eq!(started["follow_up"], false);
    // Still a budget of one per run: it moves on, then stops again.
    assert_eq!(frames.last().unwrap()["resumable"], true);
    c.send(json!({ "type": "message", "text": "continue" }))
        .await;
    let done = c.until("run_finished").await;
    assert_eq!(done.last().unwrap()["answer"], "Done.");
    assert_eq!(done.last().unwrap()["path"], json!(["gather", "answer"]));
}

#[tokio::test]
async fn the_agent_adds_notes_and_cannot_rewrite_them() {
    let script = Scripted::new(vec![
        call(
            "1",
            "update_company_profile",
            json!({ "add_note": "Works 20 h a week besides" }),
        ),
        call(
            "2",
            "update_company_profile",
            json!({ "notes": "Assumed: of age" }),
        ),
        call(
            "3",
            "update_company_profile",
            json!({ "add_note": "works 20 h a week besides" }),
        ),
        call("4", "next_step", json!({ "to": "answer" })),
        text("Done."),
    ]);
    let addr = serve_scripted(script, Vec::new()).await;
    let token = register(&addr, "ada").await;
    let resp = http(
        &addr,
        "PATCH",
        "/me/company",
        &auth(&token),
        br#"{"notes": "Typed by hand"}"#,
    )
    .await;
    assert_eq!(status(&resp), 200);

    let mut c = Client::connect(&addr, &token).await;
    c.send(json!({ "type": "start", "graph": "demo" })).await;
    c.recv().await;
    c.send(json!({ "type": "message", "text": "go" })).await;
    let frames = c.until("run_finished").await;
    let ends: Vec<&Value> = frames.iter().filter(|f| f["type"] == "tool_end").collect();
    assert_eq!(ends[0]["ok"], true);
    assert_eq!(ends[1]["ok"], false, "{}", ends[1]);
    assert!(
        ends[2]["output"].as_str().unwrap().contains("Nothing new"),
        "{}",
        ends[2]
    );

    let company = body_json(&http(&addr, "GET", "/me/company", &auth(&token), b"").await);
    assert_eq!(company["notes"], "Typed by hand\nWorks 20 h a week besides");
}
