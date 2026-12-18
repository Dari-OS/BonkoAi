//! `bonko`: talk to a running `bonko-server` from the terminal.
//!
//! ```sh
//! bonko graphs                                  # list the server's graphs
//! bonko --graph research "How tall is the Eiffel Tower in feet?"
//! bonko --graph research                        # type the task at the prompt
//! bonko --json --graph research "..."           # raw frames, one per line
//! bonko -g research -f report.md "Summarize it" # attach text, a PDF or an image
//! ```
//!
//! When the agent asks something (a line starting with `?`), type the answer
//! at the `>` prompt and the run continues where it paused. After an answer,
//! type a follow-up there; `/attach PATH` attaches a file to the next
//! message (also to an answer, when the question asks for a document). Ctrl-C cancels a run in progress
//! and quits when idle; Ctrl-D quits.

use std::io::Write as _;

use anyhow::{Context, bail};
use futures::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio_tungstenite::tungstenite::Message;

const USAGE: &str = "\
usage: bonko [--url ws://127.0.0.1:8787/ws] [--graph ID] [--json] [--file PATH]... [TASK...]
       bonko [--url ...] graphs

At the prompt, `/attach PATH` attaches a text file, PDF or PNG/JPEG image to the next message.";

struct Args {
    url: String,
    graph: Option<String>,
    json: bool,
    list: bool,
    files: Vec<String>,
    task: String,
}

fn parse_args() -> anyhow::Result<Args> {
    let mut args = Args {
        url: std::env::var("BONKO_URL").unwrap_or_else(|_| "ws://127.0.0.1:8787/ws".into()),
        graph: None,
        json: false,
        list: false,
        files: Vec::new(),
        task: String::new(),
    };
    let mut words = Vec::new();
    let mut it = std::env::args().skip(1);
    while let Some(arg) = it.next() {
        match arg.as_str() {
            "--url" => args.url = it.next().context(USAGE)?,
            "--graph" | "-g" => args.graph = Some(it.next().context(USAGE)?),
            "--json" => args.json = true,
            "--file" | "-f" => args.files.push(it.next().context(USAGE)?),
            "-h" | "--help" => {
                println!("{USAGE}");
                std::process::exit(0);
            }
            "graphs" if words.is_empty() => args.list = true,
            s if s.starts_with("--") => bail!("unknown option {s}\n{USAGE}"),
            _ => words.push(arg),
        }
    }
    args.task = words.join(" ");
    Ok(args)
}

/// `GET path` on the server behind `ws_url`; the response body.
async fn http_get(ws_url: &str, path: &str) -> anyhow::Result<String> {
    http(ws_url, "GET", path, &[]).await
}

/// A `method path` request with `body` to the server behind `ws_url`; the
/// response body of a 2xx answer.
async fn http(ws_url: &str, method: &str, path: &str, body: &[u8]) -> anyhow::Result<String> {
    let rest = ws_url
        .strip_prefix("ws://")
        .context("only ws:// URLs are supported")?;
    let host = rest.split('/').next().unwrap_or(rest);
    let mut stream = tokio::net::TcpStream::connect(host)
        .await
        .with_context(|| format!("connecting to {host}; is bonko-server running?"))?;
    stream
        .write_all(
            format!(
                "{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\
                 Content-Length: {}\r\n\r\n",
                body.len()
            )
            .as_bytes(),
        )
        .await?;
    stream.write_all(body).await?;
    let mut response = String::new();
    stream.read_to_string(&mut response).await?;
    let (head, body) = response
        .split_once("\r\n\r\n")
        .context("malformed HTTP response")?;
    let status = head.lines().next().unwrap_or(head);
    if !status.starts_with("HTTP/1.1 2") {
        let detail = body.trim();
        if detail.is_empty() {
            bail!("{status}");
        }
        bail!("{status}: {detail}");
    }
    Ok(body.to_owned())
}

/// Uploads the file at `path`; its document id.
async fn upload(url: &str, path: &str) -> anyhow::Result<String> {
    let bytes = tokio::fs::read(path)
        .await
        .with_context(|| format!("reading {path}"))?;
    let name = std::path::Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "document".to_owned());
    let body = http(
        url,
        "POST",
        &format!("/documents?name={}", encode(&name)),
        &bytes,
    )
    .await
    .with_context(|| format!("uploading {path}"))?;
    let up: Value = serde_json::from_str(&body)?;
    let id = up["id"].as_str().context("malformed upload answer")?;
    let size = match up["format"].as_str() {
        Some("pdf") => format!("PDF, {} bytes of text", up["bytes"]),
        Some("image") => format!("image, {} bytes", up["bytes"]),
        _ => format!("{} bytes", up["bytes"]),
    };
    eprintln!("attached {} ({size})", up["name"].as_str().unwrap_or(&name));
    Ok(id.to_owned())
}

/// Percent-encodes `s` for a URL query value.
fn encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// A `message` frame for `text` with `documents` attached.
fn message(text: &str, documents: &[String]) -> Message {
    if documents.is_empty() {
        self::text(json!({ "type": "message", "text": text }))
    } else {
        self::text(json!({ "type": "message", "text": text, "documents": documents }))
    }
}

async fn graphs(url: &str) -> anyhow::Result<Vec<Value>> {
    let body = http_get(url, "/graphs").await?;
    Ok(serde_json::from_str(&body)?)
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let args = parse_args()?;
    let list = graphs(&args.url).await?;

    if args.list {
        for g in &list {
            println!(
                "{}\t{} steps\t{}",
                g["id"].as_str().unwrap_or(""),
                g["steps"],
                g["title"].as_str().unwrap_or("")
            );
        }
        return Ok(());
    }

    let graph = match (&args.graph, list.as_slice()) {
        (Some(g), _) => g.clone(),
        (None, [only]) => only["id"].as_str().unwrap_or_default().to_owned(),
        (None, _) => {
            let ids: Vec<&str> = list.iter().filter_map(|g| g["id"].as_str()).collect();
            bail!("pick a graph with --graph: {}", ids.join(", "));
        }
    };

    let (mut ws, _) = tokio_tungstenite::connect_async(&args.url)
        .await
        .with_context(|| format!("connecting to {}", args.url))?;
    let mut out = Printer::new(args.json);

    ws.send(text(json!({ "type": "start", "graph": graph })))
        .await?;
    loop {
        let frame = next_frame(&mut ws).await?;
        out.frame(&frame);
        match frame["type"].as_str() {
            Some("ready") => break,
            Some("error") => bail!("the server refused graph `{graph}`"),
            _ => {}
        }
    }

    // Documents for the next message, and those of the message in flight
    // (attached again if its run fails, so a retry keeps them).
    let mut pending = Vec::new();
    for path in &args.files {
        pending.push(upload(&args.url, path).await?);
    }
    let mut in_flight = Vec::new();

    let mut running = false;
    if !args.task.trim().is_empty() {
        ws.send(message(&args.task, &pending)).await?;
        in_flight = std::mem::take(&mut pending);
        running = true;
    } else {
        out.prompt();
    }

    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    loop {
        tokio::select! {
            frame = next_frame(&mut ws) => {
                let frame = frame?;
                out.frame(&frame);
                match frame["type"].as_str() {
                    Some("run_finished" | "run_paused") => {
                        in_flight.clear();
                        running = false;
                        out.prompt();
                    }
                    // `error` answers a refused message: no run started.
                    Some("run_failed" | "error") if running => {
                        if frame["code"] != "unknown_document" {
                            pending.append(&mut in_flight);
                        }
                        in_flight.clear();
                        running = false;
                        out.prompt();
                    }
                    _ => {}
                }
            }
            line = lines.next_line(), if !running => {
                let Some(line) = line? else { break };
                let line = line.trim();
                if line.is_empty() {
                    out.prompt();
                    continue;
                }
                if let Some(path) = line.strip_prefix("/attach") {
                    let path = path.trim();
                    if path.is_empty() {
                        eprintln!("usage: /attach PATH");
                    } else if let Err(e) = upload(&args.url, path).await.map(|id| pending.push(id)) {
                        eprintln!("[{e:#}]");
                    }
                    out.prompt();
                    continue;
                }
                ws.send(message(line, &pending)).await?;
                in_flight = std::mem::take(&mut pending);
                running = true;
            }
            _ = tokio::signal::ctrl_c() => {
                if !running {
                    break;
                }
                ws.send(text(json!({ "type": "cancel" }))).await?;
            }
        }
    }
    let _ = ws.close(None).await;
    Ok(())
}

fn text(v: Value) -> Message {
    Message::Text(v.to_string().into())
}

async fn next_frame<S>(ws: &mut S) -> anyhow::Result<Value>
where
    S: futures::Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    loop {
        match ws.next().await {
            Some(Ok(Message::Text(t))) => return Ok(serde_json::from_str(&t)?),
            Some(Ok(Message::Close(_))) | None => bail!("the server closed the connection"),
            Some(Ok(_)) => {}
            Some(Err(e)) => return Err(e.into()),
        }
    }
}

/// Shows frames: answer text on stdout, progress on stderr.
struct Printer {
    json: bool,
    /// Whether this run's answer has already streamed to stdout.
    streamed: bool,
}

impl Printer {
    fn new(json: bool) -> Self {
        Self {
            json,
            streamed: false,
        }
    }

    fn prompt(&self) {
        if !self.json {
            eprint!("> ");
        }
    }

    fn frame(&mut self, f: &Value) {
        if self.json {
            println!("{f}");
            return;
        }
        let s = |k: &str| f[k].as_str().unwrap_or_default().to_owned();
        match f["type"].as_str().unwrap_or_default() {
            "ready" => eprintln!("graph `{}` ready", s("graph")),
            "run_started" => {
                self.streamed = false;
                if f["answer"] == true {
                    eprintln!("(answer)");
                } else if f["follow_up"] == true {
                    eprintln!("(follow-up)");
                }
            }
            "step" => eprintln!("\n▸ {} ({})", s("id"), s("title")),
            "tool_start" => {
                let name = s("name");
                if !matches!(name.as_str(), "next_step" | "reenter_step" | "ask_user") {
                    eprintln!("  · {name} {}", cut(&f["args"].to_string(), 160));
                }
            }
            "tool_end" if f["ok"] == false => {
                eprintln!("  ✗ {}: {}", s("name"), cut(&s("output"), 300))
            }
            "text_delta" => {
                self.streamed = true;
                print!("{}", s("text"));
                let _ = std::io::stdout().flush();
            }
            "retry" => eprintln!("\n(the model's last turn was sent back; text above is void)"),
            "run_finished" => {
                if self.streamed {
                    println!();
                } else {
                    println!("{}", s("answer"));
                }
                let path: Vec<&str> = f["path"]
                    .as_array()
                    .map(|a| a.iter().filter_map(Value::as_str).collect())
                    .unwrap_or_default();
                let reentered = match f["reentered"].as_str() {
                    Some(step) => format!(", re-entered at {step}"),
                    None => String::new(),
                };
                eprintln!("\n[steps: {}{reentered}]", path.join(" → "));
            }
            "run_paused" => {
                if self.streamed {
                    println!();
                }
                println!("\n? {}", s("question"));
                eprintln!("[paused at {}; type your answer]", last_step(f));
            }
            "run_failed" => eprintln!("\n[run failed ({}): {}]", s("code"), s("message")),
            "error" => eprintln!("[error ({}): {}]", s("code"), s("message")),
            _ => {}
        }
    }
}

fn last_step(f: &Value) -> &str {
    f["path"]
        .as_array()
        .and_then(|a| a.last())
        .and_then(Value::as_str)
        .unwrap_or("?")
}

fn cut(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_owned();
    }
    let short: String = s.chars().take(max).collect();
    format!("{short}…")
}
