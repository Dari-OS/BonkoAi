//! Validate step-graph JSON files.
//!
//! ```sh
//! cargo run -p bonko-graph --example check -- path/to/graph.json [...]
//! ```

use std::process::ExitCode;

use bonko_graph::Graph;

fn main() -> ExitCode {
    let paths: Vec<String> = std::env::args().skip(1).collect();
    if paths.is_empty() {
        eprintln!("usage: check <graph.json>...");
        return ExitCode::FAILURE;
    }
    let mut ok = true;
    for path in &paths {
        match Graph::from_path(path) {
            Ok(graph) => {
                let steps = graph.steps();
                let finals: Vec<&str> = steps
                    .iter()
                    .filter(|(_, s)| s.is_terminal())
                    .map(|(id, _)| id.as_str())
                    .collect();
                let edges: usize = steps.values().map(|s| s.next.len()).sum();
                println!(
                    "{path}: ok, {} steps, {edges} transitions, start `{}`, final: {}",
                    steps.len(),
                    graph.start(),
                    finals.join(", ")
                );
            }
            Err(e) => {
                ok = false;
                println!("{path}: {e}");
            }
        }
    }
    if ok {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}
