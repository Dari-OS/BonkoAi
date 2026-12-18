//! `bonko`: talk to a running `bonko-server` from the terminal.
//!
//! ```sh
//! bonko register ada                            # make an account (asks for a password)
//! bonko login ada                               # log in on this machine
//! bonko company                                 # show the saved company facts
//! bonko company set name="Alpha Webdesign" employees=2 vat_id=null
//! bonko graphs                                  # list the server's graphs
//! bonko "Ich will meine erste Mitarbeiterin einstellen"  # the server picks the graph
//! bonko --graph research "How tall is the Eiffel Tower in feet?"
//! bonko --graph research                        # type the task at the prompt
//! bonko --json --graph research "..."           # raw frames, one per line
//! bonko -g research -f report.md "Summarize it" # attach text, a PDF or an image
//! ```
//!
//! Without `--graph`, the server picks the graph for each new question
//! (auto mode); a user with no company saved starts with founding one.
//!
//! When the agent asks something (a line starting with `?`), type the answer
//! at the `>` prompt and the run continues where it paused. After an answer,
//! type a follow-up there; `/attach PATH` attaches a file to the next
//! message (also to an answer, when the question asks for a document).
//! When it asks for a confirmation (before filling in a form for you),
//! typing `ja` approves; anything else declines and goes to the agent as
//! your answer. Ctrl-C cancels a run in progress and quits when idle;
//! Ctrl-D quits.
//!
//! The session token from `register` or `login` is kept per server in
//! `$XDG_CONFIG_HOME/bonko/sessions.json` (or `~/.config/...`), readable by
//! you only; `BONKO_TOKEN` overrides it. `BONKO_PASSWORD` gives the password
//! without a prompt, for scripts.

use std::io::Write as _;
use std::path::PathBuf;

use anyhow::{Context, bail};
use futures::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest as _;

const USAGE: &str = "\
usage: bonko [--url ws://127.0.0.1:8787/ws] [--graph ID] [--json] [--file PATH]... [TASK...]
       bonko [--url ...] graphs
       bonko [--url ...] register|login [USERNAME]
       bonko [--url ...] logout|whoami
       bonko [--url ...] company [set KEY=VALUE... | clear]

Without --graph, the server picks the graph for each question.
`company set` changes only the keys given; a value of `null` clears a key.

At the prompt, `/attach PATH` attaches a text file, PDF or PNG/JPEG image to the next message.";

/// What to do.
#[derive(PartialEq, Eq)]
enum Command {
    Chat,
    Graphs,
    Register,
    Login,
    Logout,
    Whoami,
    Company,
}

struct Args {
    url: String,
    graph: Option<String>,
    json: bool,
    command: Command,
    files: Vec<String>,
    /// The task, or the command's arguments.
    words: Vec<String>,
}

fn parse_args() -> anyhow::Result<Args> {
    let mut args = Args {
        url: std::env::var("BONKO_URL").unwrap_or_else(|_| "ws://127.0.0.1:8787/ws".into()),
        graph: None,
        json: false,
        command: Command::Chat,
        files: Vec::new(),
        words: Vec::new(),
    };
    let mut words: Vec<String> = Vec::new();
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
            s if s.starts_with("--") => bail!("unknown option {s}\n{USAGE}"),
            command if words.is_empty() && args.command == Command::Chat => {
                args.command = match command {
                    "graphs" => Command::Graphs,
                    "register" => Command::Register,
                    "login" => Command::Login,
                    "logout" => Command::Logout,
                    "whoami" => Command::Whoami,
                    "company" => Command::Company,
                    _ => {
                        words.push(arg);
                        Command::Chat
                    }
                };
            }
            _ => words.push(arg),
        }
    }
    args.words = words;
    Ok(args)
}

/// `host:port` of the server behind `ws_url`.
fn server_host(ws_url: &str) -> anyhow::Result<&str> {
    let rest = ws_url
        .strip_prefix("ws://")
        .context("only ws:// URLs are supported")?;
    Ok(rest.split('/').next().unwrap_or(rest))
}

/// A `method path` request with `body` to the server behind `ws_url`, sent
/// with `token` if there is one; the response body of a 2xx answer.
async fn http(
    ws_url: &str,
    token: Option<&str>,
    method: &str,
    path: &str,
    body: &[u8],
) -> anyhow::Result<String> {
    let host = server_host(ws_url)?;
    let auth = token
        .map(|t| format!("Authorization: Bearer {t}\r\n"))
        .unwrap_or_default();
    let mut stream = tokio::net::TcpStream::connect(host)
        .await
        .with_context(|| format!("connecting to {host}; is bonko-server running?"))?;
    stream
        .write_all(
            format!(
                "{method} {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n{auth}\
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
        if status.starts_with("HTTP/1.1 401") && token.is_none() {
            bail!("log in first: bonko login");
        }
        // The account routes answer `{code, message}`.
        let detail = serde_json::from_str::<Value>(body)
            .ok()
            .and_then(|v| v["message"].as_str().map(str::to_owned))
            .unwrap_or_else(|| body.trim().to_owned());
        if detail.is_empty() {
            bail!("{status}");
        }
        bail!("{status}: {detail}");
    }
    Ok(body.to_owned())
}

/// Uploads the file at `path`; its document id.
async fn upload(url: &str, token: Option<&str>, path: &str) -> anyhow::Result<String> {
    let bytes = tokio::fs::read(path)
        .await
        .with_context(|| format!("reading {path}"))?;
    let name = std::path::Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "document".to_owned());
    let body = http(
        url,
        token,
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
    self::text(message_frame(text, documents, false))
}

fn message_frame(text: &str, documents: &[String], approve: bool) -> Value {
    let mut frame = json!({ "type": "message", "text": text });
    if !documents.is_empty() {
        frame["documents"] = json!(documents);
    }
    if approve {
        frame["approve"] = json!(true);
    }
    frame
}

/// Whether `line` approves a confirmation: a plain yes and nothing else, so
/// a correction ("ja, aber …") is sent as an answer that declines.
fn approves(line: &str) -> bool {
    let word = line.trim().trim_end_matches(['.', '!']).to_lowercase();
    matches!(
        word.as_str(),
        "j" | "ja" | "y" | "yes" | "ok" | "okay" | "passt" | "bestätigt" | "approve"
    )
}

async fn graphs(url: &str) -> anyhow::Result<Vec<Value>> {
    let body = http(url, None, "GET", "/graphs", &[]).await?;
    Ok(serde_json::from_str(&body)?)
}

/// The file that keeps session tokens, by server.
fn sessions_file() -> anyhow::Result<PathBuf> {
    let base = match std::env::var_os("XDG_CONFIG_HOME").filter(|v| !v.is_empty()) {
        Some(dir) => PathBuf::from(dir),
        None => PathBuf::from(std::env::var_os("HOME").context("HOME is not set")?).join(".config"),
    };
    Ok(base.join("bonko").join("sessions.json"))
}

fn read_sessions() -> serde_json::Map<String, Value> {
    sessions_file()
        .ok()
        .and_then(|f| std::fs::read_to_string(f).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

/// Keeps `token` for the server behind `url`, or forgets it.
fn save_session(url: &str, token: Option<&str>) -> anyhow::Result<()> {
    let file = sessions_file()?;
    let mut sessions = read_sessions();
    let host = server_host(url)?.to_owned();
    match token {
        Some(t) => sessions.insert(host, t.into()),
        None => sessions.remove(&host),
    };
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut f = options
        .open(&file)
        .with_context(|| format!("writing {}", file.display()))?;
    f.write_all(Value::Object(sessions).to_string().as_bytes())?;
    Ok(())
}

/// The session token for the server behind `url`: `BONKO_TOKEN`, else the
/// saved one.
fn token_for(url: &str) -> Option<String> {
    if let Ok(t) = std::env::var("BONKO_TOKEN")
        && !t.trim().is_empty()
    {
        return Some(t.trim().to_owned());
    }
    let host = server_host(url).ok()?;
    read_sessions()
        .get(host)
        .and_then(Value::as_str)
        .map(str::to_owned)
}

/// A line from the terminal, after `prompt`.
fn ask(prompt: &str) -> anyhow::Result<String> {
    eprint!("{prompt}");
    let mut line = String::new();
    std::io::stdin().read_line(&mut line)?;
    Ok(line.trim().to_owned())
}

fn password(prompt: &str) -> anyhow::Result<String> {
    if let Ok(p) = std::env::var("BONKO_PASSWORD") {
        return Ok(p);
    }
    Ok(rpassword::prompt_password(prompt)?)
}

/// `register` or `login`.
async fn log_in(args: &Args, register: bool) -> anyhow::Result<()> {
    let username = match args.words.first() {
        Some(name) => name.clone(),
        None => ask("Username: ")?,
    };
    let pw = password("Password: ")?;
    if register && std::env::var("BONKO_PASSWORD").is_err() && password("Again: ")? != pw {
        bail!("the passwords differ");
    }
    let path = if register {
        "/auth/register"
    } else {
        "/auth/login"
    };
    let body = json!({ "username": username, "password": pw }).to_string();
    let answer: Value =
        serde_json::from_str(&http(&args.url, None, "POST", path, body.as_bytes()).await?)?;
    let token = answer["token"].as_str().context("malformed login answer")?;
    save_session(&args.url, Some(token))?;
    let name = answer["user"]["username"].as_str().unwrap_or(&username);
    if register {
        eprintln!("registered and logged in as {name}");
    } else {
        eprintln!("logged in as {name}");
    }
    Ok(())
}

/// A `KEY=VALUE` argument as a JSON patch entry: `null`, whole numbers and
/// booleans as such, anything else as text.
fn patch_entry(arg: &str) -> anyhow::Result<(String, Value)> {
    let (key, value) = arg
        .split_once('=')
        .with_context(|| format!("`{arg}`: write KEY=VALUE"))?;
    let value = match value.trim() {
        "null" | "" => Value::Null,
        "true" => Value::Bool(true),
        "false" => Value::Bool(false),
        v => v
            .parse::<u64>()
            .map(Value::from)
            .unwrap_or_else(|_| Value::String(v.to_owned())),
    };
    Ok((key.trim().to_owned(), value))
}

fn print_company(company: &Value) {
    let Some(fields) = company.as_object() else {
        return;
    };
    let known: Vec<_> = fields.iter().filter(|(_, v)| !v.is_null()).collect();
    if known.is_empty() {
        println!("(no company facts saved)");
    }
    for (key, value) in known {
        match value.as_str() {
            Some(s) => println!("{key}: {s}"),
            None => println!("{key}: {value}"),
        }
    }
}

/// `logout`, `whoami` and `company`.
async fn account(args: &Args, token: Option<&str>) -> anyhow::Result<()> {
    let url = &args.url;
    match args.command {
        Command::Logout => {
            if let Some(token) = token
                && let Err(e) = http(url, Some(token), "POST", "/auth/logout", &[]).await
            {
                eprintln!("[{e:#}]");
            }
            save_session(url, None)?;
            eprintln!("logged out");
        }
        Command::Whoami => {
            let me: Value = serde_json::from_str(&http(url, token, "GET", "/me", &[]).await?)?;
            println!("{}", me["user"]["username"].as_str().unwrap_or_default());
        }
        Command::Company => {
            let words: Vec<&str> = args.words.iter().map(String::as_str).collect();
            let body = match words.as_slice() {
                [] => http(url, token, "GET", "/me/company", &[]).await?,
                ["clear"] => http(url, token, "PUT", "/me/company", b"{}").await?,
                ["set", pairs @ ..] if !pairs.is_empty() => {
                    let patch: serde_json::Map<String, Value> = pairs
                        .iter()
                        .map(|p| patch_entry(p))
                        .collect::<Result<_, _>>()?;
                    let patch = Value::Object(patch).to_string();
                    http(url, token, "PATCH", "/me/company", patch.as_bytes()).await?
                }
                _ => bail!("{USAGE}"),
            };
            print_company(&serde_json::from_str(&body)?);
        }
        _ => unreachable!("not an account command"),
    }
    Ok(())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let args = parse_args()?;
    match args.command {
        Command::Register => return log_in(&args, true).await,
        Command::Login => return log_in(&args, false).await,
        Command::Logout | Command::Whoami | Command::Company => {
            return account(&args, token_for(&args.url).as_deref()).await;
        }
        Command::Graphs | Command::Chat => {}
    }
    let list = graphs(&args.url).await?;

    if args.command == Command::Graphs {
        for g in &list {
            let founding = if g["creates_company"] == true {
                "\t(founds a company)"
            } else {
                ""
            };
            println!(
                "{}\t{} steps\t{}{founding}",
                g["id"].as_str().unwrap_or(""),
                g["steps"],
                g["title"].as_str().unwrap_or("")
            );
        }
        return Ok(());
    }
    let token = token_for(&args.url).context("log in first: bonko login")?;
    let task = args.words.join(" ");

    // Without --graph, a single graph is used; otherwise the server picks.
    let graph = match (&args.graph, list.as_slice()) {
        (Some(g), _) => Some(g.clone()),
        (None, [only]) => only["id"].as_str().map(str::to_owned),
        (None, _) => None,
    };

    let mut request = args.url.as_str().into_client_request()?;
    request
        .headers_mut()
        .insert("authorization", format!("Bearer {token}").parse()?);
    let (mut ws, _) = match tokio_tungstenite::connect_async(request).await {
        Err(tokio_tungstenite::tungstenite::Error::Http(resp)) if resp.status() == 401 => {
            bail!("the session has expired or was ended; log in again: bonko login")
        }
        connected => connected.with_context(|| format!("connecting to {}", args.url))?,
    };
    let mut out = Printer::new(args.json);

    let start = match &graph {
        Some(graph) => json!({ "type": "start", "graph": graph }),
        None => json!({ "type": "start" }),
    };
    ws.send(text(start)).await?;
    loop {
        let frame = next_frame(&mut ws).await?;
        out.frame(&frame);
        match frame["type"].as_str() {
            Some("ready") => break,
            Some("error") => match &graph {
                Some(graph) => bail!("the server refused graph `{graph}`"),
                None => bail!("the server picks no graphs; choose one with --graph"),
            },
            _ => {}
        }
    }

    // Documents for the next message, and those of the message in flight
    // (attached again if its run fails, so a retry keeps them).
    let mut pending = Vec::new();
    for path in &args.files {
        pending.push(upload(&args.url, Some(&token), path).await?);
    }
    let mut in_flight = Vec::new();

    let mut running = false;
    if !task.trim().is_empty() {
        ws.send(message(&task, &pending)).await?;
        in_flight = std::mem::take(&mut pending);
        running = true;
    } else {
        out.prompt();
    }

    // Whether the agent waits for a confirmation.
    let mut confirming = false;
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    loop {
        tokio::select! {
            frame = next_frame(&mut ws) => {
                let frame = frame?;
                out.frame(&frame);
                match frame["type"].as_str() {
                    Some("run_finished" | "run_paused") => {
                        confirming = frame["type"] == "run_paused" && frame["confirm"] == true;
                        in_flight.clear();
                        running = false;
                        out.prompt();
                    }
                    // `error` answers a refused message: no run started.
                    Some("run_failed" | "error") if running => {
                        // A kept run's documents are in the conversation already.
                        if frame["code"] != "unknown_document" && frame["resumable"] != true {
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
                    } else if let Err(e) = upload(&args.url, Some(&token), path).await.map(|id| pending.push(id)) {
                        eprintln!("[{e:#}]");
                    }
                    out.prompt();
                    continue;
                }
                let approve = confirming && approves(line);
                ws.send(text(message_frame(line, &pending, approve))).await?;
                confirming = false;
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
            "ready" => {
                let company = match f["company"]["name"].as_str() {
                    Some(name) => format!(" (company: {name})"),
                    None => String::new(),
                };
                match f["graph"].as_str() {
                    Some(graph) if f["auto"] == true => {
                        eprintln!("graph `{graph}` ready: first, founding your company{company}")
                    }
                    Some(graph) => eprintln!("graph `{graph}` ready{company}"),
                    None => eprintln!("ready; Bonko picks the graph for each question{company}"),
                }
            }
            "graph_chosen" => {
                eprintln!("→ graph `{}` ({}): {}", s("graph"), s("title"), s("reason"))
            }
            "company_updated" => eprintln!("  ✓ saved to your company profile"),
            "run_started" => {
                self.streamed = false;
                if f["answer"] == true {
                    eprintln!("(answer)");
                } else if f["resuming"] == true {
                    eprintln!("(continuing where the last run stopped)");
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
                if f["confirm"] == true {
                    eprintln!(
                        "[paused at {}: type `ja` to approve; anything else declines and is sent as \
                         your answer, e.g. a correction]",
                        last_step(f)
                    );
                } else {
                    eprintln!("[paused at {}; type your answer]", last_step(f));
                }
            }
            "run_failed" if f["resumable"] == true => eprintln!(
                "\n[run stopped ({}): {}]\n[its work is kept: send a message, such as \"weiter\", to continue]",
                s("code"),
                s("message")
            ),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_plain_yes_approves() {
        for yes in ["ja", "Ja.", "y", "OK!", "passt"] {
            assert!(approves(yes), "{yes}");
        }
        for no in ["nein", "ja, aber die Adresse ist falsch", "", "jein"] {
            assert!(!approves(no), "{no}");
        }
        assert_eq!(
            message_frame("ja", &[], true),
            json!({ "type": "message", "text": "ja", "approve": true })
        );
        assert_eq!(
            message_frame("x", &["doc_1".into()], false),
            json!({ "type": "message", "text": "x", "documents": ["doc_1"] })
        );
    }
}
