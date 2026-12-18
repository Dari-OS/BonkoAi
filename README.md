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
| `bonko-agent` | `GraphAgent`: a graph, tools and a rig model in one runnable agent; `Session` for streamed runs and follow-ups. |
| `bonko-server` | WebSocket API (axum) for web applications: one connection is one conversation. |
| `bonko-cli` | `bonko`, a terminal client for the WebSocket API. |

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
   narrows the advertised tools to the step's `tools` plus `next_step` and `ask_user`
   (a final step gets neither).
2. The model calls `next_step { "to": "<id>", "reason": "..." }`. A move that isn't an edge
   is refused, and the model is told the valid ids.
3. If the model gives a plain answer before reaching a final step, it is sent back with a
   reminder to continue.
4. The run ends when the model answers at a final step. `RunOutput` holds the answer, the
   path of steps, and rig's full response (transcript, usage).

### Asking the user

When a step can't go on without something only the user knows (a fact, a decision, a
document), the model calls `ask_user { "question": "..." }`. The run then **pauses**: it ends
before the next model call, and `RunOutput::question` holds the question (`path` ends at the
step that asked). The session keeps the paused run, and its next message is the answer: that
run continues at the same step, with the question shown next to the step's instructions
until the model moves on. Graphs ask for this in their instructions ("Frag mit `ask_user`
nach …"); `ask_user` is built in, so it isn't listed in a step's `tools`. One question per
pause: a second call in the same run is refused, as is a call at a final step or from a
resting follow-up. If the answer's run fails, the question stays pending.

### Follow-ups

`GraphAgent::session()` keeps a conversation. Its first message walks the graph as above.
Every later message is a follow-up that starts *resting* at the final step the last run
ended at: the model sees the conversation, a list of all steps, and one tool,
`reenter_step { "to": "<id>" }`. It either answers from the conversation (a question about
the result, a clarification), or calls `reenter_step` with the earliest step that has to be
redone, from where it walks the graph to a final step again. `RunOutput::reentered` says
which it chose. A run that fails or is cancelled is not kept in the conversation.

`Session::pending_question()` returns the question the session waits on, and
`is_follow_up()` is false while one is pending.

`Session::send` returns a `RunStream` of `RunItem::Event(RunEvent)` (`step`, `text_delta`,
`tool_start`, `tool_end`, `retry`) ending with `RunItem::Done(result)`; dropping it cancels
the run. `RunStream::finish()` waits for the result alone.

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
  asks once for the facts it needs (keeping stated defaults for harmless gaps) and ends
  with a personal checklist.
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
- `graphs/e1_aus_belegen.json`: works from attached documents (receipts and invoices as PDF or
  photo, bank exports as UTF-8 CSV) and produces the E1a/E1 (and U1) values for tax year 2026,
  ready to type into FinanzOnline; it files nothing. When documents are missing it asks for
  them with `ask_user` and continues once they are attached to the answer; it ends at an
  `…_unterlagen_anfordern` step only if the person can't get them now. Kennzahlen are from the 2025 forms until the 2026 ones are published.

```sh
# with bonko-server running (see below):
cargo run -p bonko-cli -- --graph e1_aus_belegen \
  -f rechnungen_2026.pdf -f konto_2026.csv -f beleg_laptop.jpg \
  "Bitte E1a für 2026 vorbereiten, Webdesign in Wien, Kleinunternehmer."
```

```sh
BONKO_GRAPH=graphs/gruendung_einzelunternehmen.json cargo run -p bonko-agent --example research -- \
  "Ich will in Wien als Webdesignerin starten, ca. 30.000 € Umsatz im Jahr, nebenbei angestellt."
```

## Server

`bonko-server` serves every graph in a folder over a WebSocket. It has no authentication, so
it binds to loopback only.

```sh
export XAI_API_KEY=... TAVILY_API_KEY=...
cargo run -p bonko-server                     # ws://127.0.0.1:8787/ws
```

| Variable | Default | |
|---|---|---|
| `BONKO_ADDR` | `127.0.0.1:8787` | Non-loopback addresses are refused unless `BONKO_ALLOW_REMOTE=1`. |
| `BONKO_GRAPHS` | `graphs` | Folder of graph files; the file stem is the graph id. |
| `BONKO_FILES` | `.` | Root folder for `read_file`. |
| `BONKO_ALLOWED_ORIGINS` | loopback | Comma-separated browser origins, e.g. `http://localhost:5173`. Clients without `Origin` (non-browser) are always allowed. |
| `BONKO_MAX_SESSIONS` | `8` | Most open connections. |
| `BONKO_MAX_DOCUMENT_BYTES` | `1048576` | Most text a document may hold (a PDF's extracted text). |
| `BONKO_MAX_UPLOAD_BYTES` | `16777216` | Largest upload, such as a PDF or an image. |
| `BONKO_MODEL`, `RUST_LOG` | | Grok model id; log filter. |

Each connection gets its own agent and browser tab, closed with the connection.

HTTP: `GET /health`, `GET /graphs` (`[{id, start, title, steps}]`, title of the start step),
`GET /graphs/{id}` (the graph JSON, for drawing it), `GET /ws` (WebSocket upgrade),
`POST /documents` and `DELETE /documents/{id}` (below).

### Documents

Upload a UTF-8 text file (Markdown, CSV, source code, …), a PDF, or a PNG or JPEG image
with its bytes as the body, then attach it to a `message` by id:

```sh
curl --data-binary @report.md 'http://127.0.0.1:8787/documents?name=report.md'
# 201 {"id":"doc_3f…","name":"report.md","format":"text","bytes":5120}
curl --data-binary @q3.pdf 'http://127.0.0.1:8787/documents?name=q3.pdf'
# 201 {"id":"doc_8a…","name":"q3.pdf","format":"pdf","bytes":18233}
curl --data-binary @screenshot.png 'http://127.0.0.1:8787/documents?name=screenshot.png'
# 201 {"id":"doc_c1…","name":"screenshot.png","format":"image","bytes":48211}
```

A PDF (recognized by its `%PDF-` header, not its name) is stored as its extracted text;
`bytes` is the size of that text. Layout, images and tables' grid lines are lost. Scanned
pages have no text layer and are refused; run OCR on them first.

The server puts each attached document's text before the message, in a
`<document name="…">` element. Images go to the model as they are, as image parts of the
same user message (each after a line naming it), so Grok sees them itself; a model that
can't read images gets a placeholder instead. Type is recognized from the bytes, not the
name. Attached documents and images stay in the conversation for follow-ups, so every
later run sends them again. A document can be attached for an hour, to any number of messages; ids are
random and not tied to a connection. Refusals: `400` empty, `413` over
`BONKO_MAX_UPLOAD_BYTES` or `BONKO_MAX_DOCUMENT_BYTES`, `415` not UTF-8 text, a PDF, or a PNG
or JPEG image (GIF and WebP are refused), `422` a PDF that can't be read (broken, encrypted, or scanned
without text), `507` the server holds 32 MiB of
documents, `403` a browser origin that may not open the WebSocket either.
`DELETE /documents/{id}` removes one early.

### Protocol

JSON text frames with a `type` field; at most 64 kB from the client. One run at a time per
connection.

Client → server:

| `type` | Fields | |
|---|---|---|
| `start` | `graph` | Open a conversation on a graph (replaces an open one). Answered by `ready`. |
| `message` | `text`, `documents`? | The first task, the answer to a `run_paused` question, or a follow-up once a run has finished. `documents`: ids from `POST /documents`. |
| `cancel` | | Stop the run in progress. |

Server → client:

| `type` | Fields | |
|---|---|---|
| `ready` | `graph`, `spec`, `protocol` (`2`) | The conversation is open; `spec` is the graph. |
| `run_started` | `run`, `follow_up`, `answer` | `run` numbers the connection's runs from 1. `answer`: the message answers a `run_paused` question. |
| `step` | `run`, `id`, `title`, `path` | The run is at a new step (also at the start of a first run). |
| `text_delta` | `run`, `text` | Streamed model text. |
| `tool_start` | `run`, `id`, `name`, `args` | A tool call starts (`next_step`, `reenter_step` and `ask_user` included). |
| `tool_end` | `run`, `id`, `name`, `ok`, `output`, `truncated` | Its result, cut to 4 kB. |
| `retry` | `run`, `turn` | The model's turn was sent back; discard its streamed text. |
| `run_finished` | `run`, `answer`, `path`, `reentered`, `usage` | `reentered` is the step a follow-up went back to, or `null`. |
| `run_paused` | `run`, `question`, `path` | The run asks the user something; the next `message` is the answer and continues at `path`'s last step. |
| `run_failed` | `run`, `code`, `message` | `code`: `cancelled`, `stopped` (a step's `max_turns`), `max_turns`, `unfinished`, `model`. The message is not kept; send it again to retry. |
| `error` | `code`, `message` | A refused frame: `bad_message`, `unknown_graph`, `unknown_document`, `not_started`, `busy`, `idle`, `agent_unavailable`. The connection stays open. |

From a web page:

```js
const ws = new WebSocket("ws://127.0.0.1:8787/ws");
ws.onopen = () => ws.send(JSON.stringify({ type: "start", graph: "gruendung_einzelunternehmen" }));
ws.onmessage = ({ data }) => {
  const f = JSON.parse(data);
  if (f.type === "ready") ws.send(JSON.stringify({ type: "message", text: "Ich will ... gründen." }));
  if (f.type === "text_delta") answerEl.textContent += f.text;
  if (f.type === "step") highlightStep(f.id);
  if (f.type === "run_paused") showQuestion(f.question); // answer with a `message`
};
```

### CLI

```sh
cargo run -p bonko-cli -- graphs
cargo run -p bonko-cli -- --graph gruendung_einzelunternehmen "Ich will in Wien als Webdesignerin starten."
cargo run -p bonko-cli -- -g gruendung_einzelunternehmen -f businessplan.md "Prüf meinen Plan."
```

Steps and tool calls go to stderr, the answer to stdout. When the agent asks something
(`? …`), type the answer at the `>` prompt and the run continues; after an answer, type
follow-ups there; Ctrl-C cancels a run, Ctrl-D quits. `--json` prints the raw frames,
`--url` (or `BONKO_URL`) points at another server, and `--graph` may be left out when the
server has one graph. `--file` (`-f`, repeatable) attaches a text file, PDF or PNG/JPEG image to the first message;
at the prompt, `/attach PATH` attaches one to the next message.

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
