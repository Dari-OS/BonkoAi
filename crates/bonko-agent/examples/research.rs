//! Walk `research.json` with Grok and all four tools.
//!
//! ```sh
//! export XAI_API_KEY=...              # model
//! export BRAVE_SEARCH_API_KEY=...     # web_search
//! cargo run -p bonko-agent --example research -- "How tall is the Eiffel Tower in feet?"
//! ```
//!
//! Optional: `BONKO_GRAPH=path/to/flow.json` to walk another graph,
//! `BONKO_MODEL=grok-4.6` to pick another Grok model.

use bonko_agent::GraphAgent;
use bonko_agent::bonko_graph::Graph;
use bonko_agent::bonko_tools::{Browser, ReadFile, RunJs, WebSearch};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let question = std::env::args().skip(1).collect::<Vec<_>>().join(" ");
    if question.is_empty() {
        return Err("usage: research <question>".into());
    }

    let graph_path = std::env::var("BONKO_GRAPH").unwrap_or_else(|_| {
        concat!(env!("CARGO_MANIFEST_DIR"), "/examples/research.json").to_owned()
    });
    let browser = Browser::default();
    let agent = GraphAgent::grok(Graph::from_path(graph_path)?)?
        .tool(ReadFile::new(".")?)
        .tool(WebSearch::brave_from_env()?)
        .tool(browser.clone())
        .tool(RunJs::new())
        .build()?;

    let result = agent.run(question).await;
    browser.close().await;
    let run = result?;

    println!("{}\n", run.answer);
    eprintln!("steps: {}", run.path.join(" → "));
    eprintln!("model calls: {}", run.response.requests());
    Ok(())
}
