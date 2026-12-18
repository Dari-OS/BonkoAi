//! The WebSocket API against a scripted model.

use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use bonko_agent::GraphAgent;
use bonko_agent::bonko_graph::Graph;
use bonko_server::Server;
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

async fn serve_scripted(script: Scripted, origins: Vec<String>) -> String {
    let graphs = BTreeMap::from([("demo".to_owned(), graph())]);
    let app = Server::new(graphs, move |g: &Graph| {
        let model = Model::new(MockScript::new("scripted"), script.clone());
        Ok(GraphAgent::builder(model, g.clone()).build()?.into())
    })
    .allowed_origins(origins)
    .router();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("127.0.0.1:{}", addr.port())
}

struct Client(WebSocketStream<MaybeTlsStream<TcpStream>>);

impl Client {
    async fn connect(addr: &str) -> Self {
        let (ws, _) = tokio_tungstenite::connect_async(format!("ws://{addr}/ws"))
            .await
            .unwrap();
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
    let mut c = Client::connect(&addr).await;

    c.send(json!({ "type": "start", "graph": "demo" })).await;
    let ready = c.recv().await;
    assert_eq!(ready["type"], "ready");
    assert_eq!(ready["spec"]["start"], "gather");
    assert_eq!(ready["protocol"], 2);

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
    let mut c = Client::connect(&addr).await;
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
async fn protocol_errors_keep_the_socket_open() {
    let addr = serve(vec![None], Vec::new()).await;
    let mut c = Client::connect(&addr).await;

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

    // Still usable: the script is spent, so the model fails.
    c.send(json!({ "type": "message", "text": "go" })).await;
    let failed = c.until("run_failed").await;
    assert_eq!(failed.last().unwrap()["code"], "model");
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

    let mut req = format!("ws://{addr}/ws").into_client_request().unwrap();
    req.headers_mut()
        .insert("origin", "http://localhost:5173".parse().unwrap());
    tokio_tungstenite::connect_async(req).await.unwrap();
}

#[tokio::test]
async fn configured_origins_replace_loopback() {
    let addr = serve(Vec::new(), vec!["https://app.example".to_owned()]).await;
    let mut req = format!("ws://{addr}/ws").into_client_request().unwrap();
    req.headers_mut()
        .insert("origin", "https://app.example".parse().unwrap());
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

    let up = http(
        &addr,
        "POST",
        "/documents?name=notes%2Fgreeting.txt",
        "",
        "hello from the file".as_bytes(),
    )
    .await;
    assert!(up.starts_with("HTTP/1.1 201"), "{up}");
    let up = body_json(&up);
    assert_eq!(up["name"], "greeting.txt");
    assert_eq!(up["bytes"], 19);
    let id = up["id"].as_str().unwrap().to_owned();

    let mut c = Client::connect(&addr).await;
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

    let gone = http(&addr, "DELETE", &format!("/documents/{id}"), "", b"").await;
    assert!(gone.starts_with("HTTP/1.1 204"), "{gone}");
    let again = http(&addr, "DELETE", &format!("/documents/{id}"), "", b"").await;
    assert!(again.starts_with("HTTP/1.1 404"), "{again}");
}

#[tokio::test]
async fn bad_uploads_are_refused() {
    let addr = serve(Vec::new(), Vec::new()).await;
    let empty = http(&addr, "POST", "/documents?name=a", "", b"").await;
    assert!(empty.starts_with("HTTP/1.1 400"), "{empty}");
    let binary = http(&addr, "POST", "/documents?name=a", "", &[0xff, 0x00, 0xfe]).await;
    assert!(binary.starts_with("HTTP/1.1 415"), "{binary}");
    let big = vec![b'a'; 1024 * 1024 + 1];
    let big = http(&addr, "POST", "/documents?name=a", "", &big).await;
    assert!(big.starts_with("HTTP/1.1 413"), "{big}");
    let foreign = http(
        &addr,
        "POST",
        "/documents?name=a",
        "Origin: https://evil.example\r\n",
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

    let png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR-rest-of-image";
    let up = http(&addr, "POST", "/documents?name=square.png", "", png).await;
    assert!(up.starts_with("HTTP/1.1 201"), "{up}");
    let up = body_json(&up);
    assert_eq!(up["format"], "image");
    assert_eq!(up["bytes"], png.len());
    let gif = http(&addr, "POST", "/documents?name=a.gif", "", b"GIF89a....").await;
    assert!(gif.starts_with("HTTP/1.1 415"), "{gif}");

    let mut c = Client::connect(&addr).await;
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
