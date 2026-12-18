//! Walk `research.json` with Claude and all four tools.
//!
//! ```sh
//! export ANTHROPIC_API_KEY=...        # model
//! export BRAVE_SEARCH_API_KEY=...     # web_search
//! cargo run -p bonko-agent --example research -- "How tall is the Eiffel Tower in feet?"
//! ```
//!
//! Optional: `BONKO_GRAPH=path/to/flow.json` to walk another graph,
//! `BONKO_MODEL=claude-sonnet-5-5` to pick another Claude model.

use bonko_agent::GraphAgent;
use bonko_agent::bonko_graph::Graph;
use bonko_agent::bonko_tools::{Browser, ReadFile, RunJs, WebSearch};
use rig_core::providers::anthropic::{self, Anthropic};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let question = std::env::args().skip(1).collect::<Vec<_>>().join(" ");
    if question.is_empty() {
        return Err("usage: research <question>".into());
    }

    let graph_path = std::env::var("BONKO_GRAPH").unwrap_or_else(|_| {
        concat!(env!("CARGO_MANIFEST_DIR"), "/examples/research.json").to_owned()
    });
    let model_id =
        std::env::var("BONKO_MODEL").unwrap_or_else(|_| anthropic::CLAUDE_OPUS_5_5.to_owned());

    let model = Anthropic::from_env()?.completion(model_id);
    let browser = Browser::default();
    let agent = GraphAgent::builder(model, Graph::from_path(graph_path)?)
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
