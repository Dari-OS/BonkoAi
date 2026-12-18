//! `bonko-server`: the WebSocket API with Grok and the four bundled tools.
//!
//! Environment:
//! - `XAI_API_KEY` (model), `TAVILY_API_KEY` (web_search); `BONKO_MODEL` picks another Grok model.
//! - `BONKO_ADDR`: listen address, default `127.0.0.1:8787`. Only loopback
//!   addresses are accepted, unless `BONKO_ALLOW_REMOTE=1`.
//! - `BONKO_GRAPHS`: folder of graph files, default `graphs`.
//! - `BONKO_FILES`: root folder for `read_file`, default `.`.
//! - `BONKO_ALLOWED_ORIGINS`: comma-separated browser origins; default loopback only.
//! - `BONKO_MAX_SESSIONS`: most open connections, default 8.
//! - `BONKO_MAX_TURNS`: most model calls in one run, default 150.
//! - `BONKO_MAX_DOCUMENT_BYTES`: most text a document may hold, default 1 MiB.
//! - `BONKO_MAX_UPLOAD_BYTES`: largest upload (such as a PDF), default 16 MiB.
//! - `BONKO_DB`: the SQLite file with user accounts and company profiles,
//!   default `bonko.db`.
//! - `BONKO_CREATION_GRAPH`: the graph that founds a company, default
//!   `gruendung_einzelunternehmen` when that graph is loaded. `none` turns
//!   it off.
//! - `BONKO_BROWSER`: `headless` (default) or `window`. With `window` the
//!   browser opens a visible window on this machine, where the user logs in
//!   to portals themselves, so the agent can fill in forms for them; run the
//!   server on the user's own computer for that.
//! - `BONKO_BROWSER_PROFILE`: a Chromium profile folder kept between
//!   conversations (logins, cookies); default a fresh temporary one. With a
//!   shared profile, only one conversation can use the browser at a time.

use std::net::SocketAddr;
use std::path::PathBuf;

use anyhow::{Context, bail};
use bonko_agent::bonko_tools::{Browser, BrowserConfig, ReadFile, RunJs, WebSearch};
use bonko_agent::{GraphAgent, GraphRouter};
use bonko_server::accounts::Accounts;
use bonko_server::documents::Limits;
use bonko_server::{ConversationEnv, Server, SessionAgent, load_graphs};
use futures::FutureExt;
use rig_core::tool::Tool as _;

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.trim().is_empty())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    let addr: SocketAddr = env("BONKO_ADDR")
        .unwrap_or_else(|| "127.0.0.1:8787".to_owned())
        .parse()
        .context("BONKO_ADDR must be host:port with an IP host")?;
    if !addr.ip().is_loopback() && env("BONKO_ALLOW_REMOTE").as_deref() != Some("1") {
        bail!(
            "{addr} is reachable from other machines, and the server has no TLS: passwords \
             and session tokens would cross the network in clear text; set \
             BONKO_ALLOW_REMOTE=1 to allow it (behind a TLS proxy)"
        );
    }

    let graphs_dir = env("BONKO_GRAPHS").unwrap_or_else(|| "graphs".to_owned());
    let graphs = load_graphs(&graphs_dir)?;
    if graphs.is_empty() {
        bail!("no graph files (*.json) in {graphs_dir}");
    }

    let creation_graph = match env("BONKO_CREATION_GRAPH").as_deref() {
        Some("none") => None,
        Some(id) if graphs.contains_key(id) => Some(id.to_owned()),
        Some(id) => bail!("BONKO_CREATION_GRAPH: no graph `{id}` in {graphs_dir}"),
        None => Some("gruendung_einzelunternehmen".to_owned()).filter(|id| graphs.contains_key(id)),
    };

    let db = env("BONKO_DB").unwrap_or_else(|| "bonko.db".to_owned());
    let accounts = Accounts::open(&db).with_context(|| format!("opening {db}"))?;

    let model = bonko_agent::default_model().context("XAI_API_KEY")?;
    let search = WebSearch::from_env().context("TAVILY_API_KEY")?;
    let files = ReadFile::new(env("BONKO_FILES").unwrap_or_else(|| ".".to_owned()))
        .context("BONKO_FILES")?;

    let max_turns = match env("BONKO_MAX_TURNS") {
        Some(v) => v.parse().context("BONKO_MAX_TURNS")?,
        None => bonko_agent::DEFAULT_MAX_TURNS,
    };

    let window = match env("BONKO_BROWSER").as_deref() {
        None | Some("headless") => false,
        Some("window") => true,
        Some(other) => bail!("BONKO_BROWSER must be `window` or `headless`, not `{other}`"),
    };
    let profile = env("BONKO_BROWSER_PROFILE").map(PathBuf::from);

    // Picks the graph for each new question in auto mode.
    let router = GraphRouter::new(model.clone(), &graphs);
    let factory = move |graph: &bonko_agent::bonko_graph::Graph, conv: &ConversationEnv| {
        // One browser tab per conversation, closed when it ends. It may
        // upload the files the user attached; any call that changes a page
        // waits for the user's approval.
        let browser = Browser::new(BrowserConfig {
            headless: !window,
            profile_dir: profile.clone(),
            upload_dir: Some(conv.files.clone()),
            ..BrowserConfig::default()
        });
        let agent = GraphAgent::builder(model.clone(), graph.clone())
            .max_turns(max_turns)
            .tool(files.clone())
            .tool(search.clone())
            .tool(browser.clone())
            .tool(RunJs::new())
            .needs_confirmation(Browser::NAME, Browser::changes_page);
        Ok(SessionAgent {
            agent,
            close: Some(async move { browser.close().await }.boxed()),
        })
    };

    let origins: Vec<String> = env("BONKO_ALLOWED_ORIGINS")
        .map(|v| v.split(',').map(|o| o.trim().to_owned()).collect())
        .unwrap_or_default();
    let max_sessions = match env("BONKO_MAX_SESSIONS") {
        Some(v) => v.parse().context("BONKO_MAX_SESSIONS")?,
        None => 8,
    };
    let mut limits = Limits::default();
    if let Some(v) = env("BONKO_MAX_DOCUMENT_BYTES") {
        limits.max_document = v.parse().context("BONKO_MAX_DOCUMENT_BYTES")?;
        limits.max_total = limits.max_total.max(limits.max_document);
    }
    if let Some(v) = env("BONKO_MAX_UPLOAD_BYTES") {
        limits.max_upload = v.parse().context("BONKO_MAX_UPLOAD_BYTES")?;
    }

    let ids: Vec<&String> = graphs.keys().collect();
    tracing::info!("graphs: {ids:?}");
    tracing::info!("accounts in {db}; company creation graph: {creation_graph:?}");
    let mut server = Server::new(graphs, accounts, factory)
        .graph_router(router)
        .gmail_from_env()?;
    if let Some(id) = creation_graph {
        server = server.creation_graph(id);
    }
    let app = server
        .allowed_origins(origins)
        .max_sessions(max_sessions)
        .document_limits(limits)
        .router();

    let listener = tokio::net::TcpListener::bind(addr).await?;
    tracing::info!("listening on ws://{addr}/ws");
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}
