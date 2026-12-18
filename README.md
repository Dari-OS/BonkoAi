# BonkoAi

A Rust library for [rig](https://github.com/0xPlaygrounds/rig) agents that work through a
task as a graph of steps defined in JSON. On every model call the agent sees its current
step, what to do there, and which steps may follow with the condition for each. It moves on
by calling a `next_step` tool.

The default model is Grok (`grok-4.7`) on xAI's API, keyed from `XAI_API_KEY`. Any other
rig model works too.

## Crates

| Crate | What it holds |
|---|---|
| `bonko-graph` | Step-graph types, JSON loading and validation, and `Walk` (position + path). No LLM code. |
| `bonko-tools` | Four rig tools, each behind a feature: `read_file` (`fs`), `web_search` (`web-search`, Tavily by default, or Brave), `browser` (`browser`, Chromium via DevTools), `run_js` (`js`, QuickJS sandbox). |
| `bonko-agent` | `GraphAgent`: a graph, tools and a rig model in one runnable agent. |

## Graph file

```json
{
  "start": "search",
  "steps": {
    "search": {
      "title": "Search",
      "instructions": "Find sources with web_search.",
      "tools": ["web_search", "browser"],
      "max_turns": 10,
      "next": [
        { "to": "answer", "when": "you have enough sources" }
      ]
    },
    "answer": {
      "title": "Answer",
      "instructions": "Write the answer and cite the URLs.",
      "tools": []
    }
  }
}
```

- `tools`: tools allowed at this step. Leave it out to allow every registered tool; `[]` allows none.
- `next`: steps that may follow, each with a plain-language `when`. A step without `next` is final.
- `max_turns` (optional): most model calls at this step before the run stops.
- Loops are allowed (e.g. `compute` → `search`), as long as every step can still reach a final step.

Loading rejects unknown fields, missing targets, duplicate edges, unreachable steps, and
steps that can never reach a final step. Building the agent rejects steps that name a tool
that was not registered.

## How a run works

1. Before each model call, a hook rewrites the system prompt as your preamble plus a
   **Current step** section (instructions, next steps and their conditions, path so far). It also
   narrows the advertised tools to the step's `tools` plus `next_step`.
2. The model calls `next_step { "to": "<id>", "reason": "..." }`. A move that isn't an edge
   is refused, and the model is told the valid ids.
3. If the model gives a plain answer before reaching a final step, it is sent back with a
   reminder to continue.
4. The run ends when the model answers at a final step. `RunOutput` holds the answer, the
   path of steps, and rig's full response (transcript, usage).

## Usage

```rust
use bonko_agent::GraphAgent;
use bonko_agent::bonko_graph::Graph;
use bonko_agent::bonko_tools::{Browser, ReadFile, RunJs, WebSearch};
// Grok by default (XAI_API_KEY; BONKO_MODEL overrides the model id).
let agent = GraphAgent::grok(Graph::from_path("flow.json")?)?
    .tool(ReadFile::new(".")?)
    .tool(WebSearch::from_env()?)
    .tool(Browser::default())
    .tool(RunJs::new())
    .append_preamble("You are a careful research assistant.")
    .build()?;

let run = agent.run("How tall is the Eiffel Tower in feet?").await?;
println!("{}  ({})", run.answer, run.path.join(" → "));
```

Any rig `Tool + Clone` can be registered with `.tool(...)`; steps refer to it by its `NAME`.

To use another model, pass it to `GraphAgent::builder(model, graph)` instead, e.g.
`rig_core::providers::anthropic::Anthropic::from_env()?.completion("claude-opus-5-5")`.

### Example

`crates/bonko-agent/examples/research.json` is a plan → search → compute → answer graph.

```sh
export XAI_API_KEY=...
export TAVILY_API_KEY=...
cargo run -p bonko-agent --example research -- "How tall is the Eiffel Tower in feet?"
```

`BONKO_GRAPH` picks another graph file; `BONKO_MODEL` another Grok model.

### Graphs

`graphs/` holds ready-made graphs; a test checks that each one loads and only uses the four
bundled tools. Validate any graph file with `cargo run -p bonko-graph --example check -- <file>`.

- `graphs/gruendung_einzelunternehmen.json`: founding a sole proprietorship in Austria
  (ID Austria, NeuFö, trade licence or chamber registration, SVS, Finanzamt, employees,
  Firmenbuch), researched against official sources as of December 2026. The guiding agent
  states its assumptions when facts are missing and ends with a personal checklist.
- Follow-up workflows for a running sole proprietorship, same structure (sections `s0`… ending
  in a `…_zeitplan` and `…_fertig` step). Their research rests mostly on statute texts (RIS)
  and a few official pages; unverified values are marked "prüfen" or "Schätzung" in the step
  text so the guiding agent checks them at run time:
  - `erster_mitarbeiter.json`: hiring the first employee
  - `jahrespflichten_steuer_svs.json`: yearly tax, VAT and SVS duties
  - `eu_geschaefte_umsatzsteuer.json`: selling to or buying from other EU countries
  - `firmenbucheintragung_eu.json`: entering (or leaving) the Firmenbuch as e.U.
  - `gewerbe_erweitern_standort.json`: adding a trade, moving or opening a branch
  - `foerderungen_gruendung.json`: start-up funding (aws, AMS, regional programmes)
  - `auszeit_krankheit_karenz.json`: illness, maternity, care or a planned break
  - `aenderung_name_adresse.json`: name, address, bank or delivery address changes
  - `gewerbe_ruhend_melden.json`: suspending the trade and resuming it
  - `einbringung_in_gmbh.json`: converting into a GmbH or FlexCo
  - `partneraufnahme_og_kg.json`: taking in a partner (OG or KG)
  - `betriebsschliessung.json`: closing the business for good
- Further workflows researched with the full parallel web search (sections and search agents):
  - `vorpruefung_taetigkeit_besteuerung.json`: before founding, which activity type, tax regime
    and legal form fits (entry point that hands over to the founding graph)
  - `gruendung_aus_anstellung_oder_arbeitslosigkeit.json`: founding while employed or unemployed
  - `kleinunternehmergrenze_ueberschritten.json`: crossing or giving up the small-business VAT limit
  - `gastronomie_eroeffnung.json`: opening a café, restaurant or snack bar
  - `betriebsuebergabe.json`: handing over or selling the business, including death of the owner
  - `insolvenz_einzelunternehmer.json`: financial distress and insolvency (not legal advice)

```sh
BONKO_GRAPH=graphs/gruendung_einzelunternehmen.json cargo run -p bonko-agent --example research -- \
  "Ich will in Wien als Webdesignerin starten, ca. 30.000 € Umsatz im Jahr, nebenbei angestellt."
```

## Tools

- **read_file**: text files under one root folder; `..` and symlinks out of the root are refused.
  Optional line `offset`/`limit`; output capped (100 kB default).
- **web_search**: Tavily Search API by default (`TAVILY_API_KEY`, via `WebSearch::from_env`).
  Brave is built in too (`WebSearch::brave_from_env`, `BRAVE_SEARCH_API_KEY`). Implement
  `SearchBackend` for another provider.
- **browser**: one Chromium tab kept across calls. Actions: `open`, `text`, `links`, `click`,
  `type`, `screenshot` (saved as PNG; the path is returned). Needs Chromium or Chrome installed.
- **run_js**: QuickJS with built-ins only (no fs, network, timers or modules), a fresh runtime
  per call, 5 s / 64 MiB limits, captured `console.log`, and promises awaited.

Tool errors (bad path, bad selector, refused move...) are passed to the model so it can
correct itself.

## Development

The toolchain is pinned in `rust-toolchain.toml` (rig 0.47 needs Rust 1.97.1).

```sh
cargo test --workspace                                # offline; uses a scripted model
cargo test -p bonko-tools -- --ignored browser        # needs local Chromium
cargo test -p bonko-tools -- --ignored tavily         # needs TAVILY_API_KEY
cargo test -p bonko-tools -- --ignored brave          # needs BRAVE_SEARCH_API_KEY
```
