# Bonkoai

Bonkoai is an English voice assistant that walks a foreign founder through registering an Austrian sole proprietorship (Einzelunternehmen, freies Gewerbe) and drafts the checklist. It is not a licensed Steuerberater. The founder files GISA, NeuFöG, Verf24/FinanzOnline and SVS themselves.

## Quick Start

### 1. Environment

Create a gitignored `.env` at the repo root with your backend API keys:

```bash
XAI_API_KEY=...
TAVILY_API_KEY=...
```

### 2. Terminal 1 — Rust backend (`bonko-server`)

```bash
set -a; source .env; set +a
cargo run -p bonko-server
```

- Listens on `http://127.0.0.1:8787` (WebSocket `/ws`, HTTP `/auth/*`, `/me`, `/me/company`, `/documents`, `/graphs`).
- Automatic workflow routing is enabled by default across all graphs in `graphs/`.
- Optional environment variables: `BONKO_BROWSER=window` (opens a visible Chromium window for portal logins/form filling), `BONKO_DB=bonko.db` (SQLite path).

### 3. Terminal 2 — Frontend (`frontend/`)

```bash
cd frontend && npm install && npm run dev
```

- Opens **http://127.0.0.1:5173** and proxies `/bonko` (including WebSocket `/bonko/ws`) to `http://127.0.0.1:8787`.
- Sign in or create an account in the app to start the guided advisor, import an existing company, and upload documents.

### 4. Optional — Voice assistant (LiveKit + Percept-1)

Only needed if you want live voice with `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, and `MAZED_API_KEY` set in `agent/.env` (or `agent/.env.local`) and `demo-frontend/.env.local`:

```bash
# Terminal 3 — LiveKit token server (http://127.0.0.1:8788, proxied at /api)
cd demo-frontend && npm install && node server/token.mjs
```

```bash
# Terminal 4 — Python voice worker (`ENGINE_MODE=bonko`, `BONKO_GRAPH=auto` in agent/.env)
cd agent && uv run bonkoai-voice dev
```

## Team frontend

Run the engine and worker as below. Start the session API with `cd demo-frontend && npm ci && node server/token.mjs`, then `cd frontend && npm ci && npm run dev` in another terminal. Use a separate port for the legacy demo.

Mazed joins LiveKit from outside your computer. For voice and vision put a reachable `LIVEKIT_URL` (wss), `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` and optionally a dedicated `MAZED_API_KEY` in the ignored `agent/.env.cloud.local`. Restart the worker after changing credentials. Loopback LiveKit supports local participants and tree commands only.

## Architecture

Three processes:

1. **engine/** — Rust HTTP on `127.0.0.1:8787`. Owns the decision graph.
   - `POST /v1/sessions`
   - `GET /v1/sessions/{id}`
   - `POST /v1/sessions/{id}/answers` with `{fact, value}`
   - `POST /v1/sessions/{id}/back` with `{node_id}`
   - `POST /v1/sessions/{id}/documents`
   - Success body is a `SessionState` JSON object.
   - Errors are `{"error": string}` with status `400` or `404`.
2. **agent/** — Python LiveKit worker. Percept-1 (Mazed) realtime voice and vision, English only.
   - `ENGINE_MODE=mock` uses the built-in graph.
   - `ENGINE_MODE=http` talks to the engine.
   - Publishes `SessionState` on the LiveKit text topic `bonkoai.tree`.
   - Listens on `bonkoai.command` for `{"type":"back","node_id"}` and `{"type":"answer","fact","value"}`.
   - Agent name dispatched: `bonkoai`.
   - Optional Gmail `draft_email` and `confirm_send_email` tools (checklist / reminder) via `GMAIL_*` in `agent/.env.cloud.local`.
3. **demo-frontend/** — temporary Vite React demo UI (teammate owns the real frontend).
   - Mints a LiveKit token that dispatches agent `bonkoai`.
   - Renders the tree (active path and faded dormant branch), facts, and documents.
   - Camera and screen share so Percept-1 can see a Meldezettel or the GISA page.
   - Vite proxies `/api` to the token server on `127.0.0.1:8788`.

Backtracking: answers stay in memory. Stepping back to a question recomputes the path. Abandoned nodes stay visible as dormant.

## What the founder walks through

- Activity and whether it is a free trade (freies Gewerbe).
- Full-time or side activity, and expected revenue.
- Kleinunternehmer versus regular VAT, including the branch that fades when revenue changes.
- Address (spoken, typed, or shown on camera, for example a Meldezettel).
- A draft checklist for the filings the founder submits themselves:
  - GISA
  - NeuFöG
  - Verf24 / FinanzOnline
  - SVS

The graph decides the branch. Percept-1 only hears and sees. The web UI shows the active path, the dormant branch, the collected facts, and the document draft.

## Run

LiveKit Cloud keys and `MAZED_API_KEY` live only in `.env.local` files.

Engine:

```bash
cd engine && cargo run
```

Listens on `127.0.0.1:8787`.

Agent:

```bash
cd agent && cp .env.local.example .env.local && uv run bonkoai-voice dev
```

Gmail (optional — checklist / reminder emails draft first, then confirm by voice):

1. Set `GMAIL_USER` in `agent/.env.cloud.local` (never commit secrets).
2. Either `GMAIL_APP_PASSWORD` (Google Account → Security → App passwords), or
   `GMAIL_CLIENT_ID` + `GMAIL_CLIENT_SECRET` + `GMAIL_REFRESH_TOKEN`
   (scope `https://www.googleapis.com/auth/gmail.send`).
3. Optional `GMAIL_FROM` (defaults to `GMAIL_USER`).

Demo frontend:

```bash
cd demo-frontend && cp .env.example .env.local && npm install && npm run dev
```

Opens `http://127.0.0.1:5173/`. Without LiveKit keys, enable **Replay sample**.

For a local call without a LiveKit Cloud project, install [LiveKit Server](https://docs.livekit.io/transport/self-hosting/local/) and run `livekit-server --dev --bind 127.0.0.1`.
Set `LIVEKIT_URL=ws://127.0.0.1:7880`, `LIVEKIT_API_KEY=devkey`, and `LIVEKIT_API_SECRET=secret` in both local env files. These are local development credentials only. The agent still needs a working `MAZED_API_KEY`; the shared event key may hit its concurrent-session limit.
The token server reloads credentials on each request and can also read them from `agent/.env.local`. After changing agent credentials, restart the voice worker.
Replay mode never joins a call or requests camera/microphone access.

## Workflow graphs

Each graph file starts with a `title` and a `description` saying what it is for and where it
borders on similar graphs; the server's router reads them to pick the graph for a question
(see "Picking the graph" below).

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
- Where a graph tells the person to file something online (Gewerbeanmeldung, Verf24, U15, U12,
  E1/U1, OSS, SVS changes, ELDA, GISA Zurücklegung, AMS, funding applications, …), it offers
  to fill the form in for them instead, with steps `…_ausfuellen` and `…_absenden`: the
  person approves the values, logs in themselves, and approves again before submitting
  (see "Filling in forms for the user" below). 35 filings across the 20 graphs; portal menu
  paths are marked "im Portal prüfen", since the agent reads the live page.
- `graphs/e1_aus_belegen.json`: works from attached documents (receipts and invoices as PDF or
  photo, bank exports as UTF-8 CSV) and produces the E1a/E1 (and U1) values for tax year 2026,
  ready to type into FinanzOnline; it files nothing. When documents are missing it asks for
  them with `ask_user` and continues once they are attached to the answer; it ends at an
  `…_unterlagen_anfordern` step only if the person can't get them now. Kennzahlen are from the 2025 forms until the 2026 ones are published.

```sh
# with bonko-server running:
cargo run -p bonko-cli -- --graph e1_aus_belegen \
  -f rechnungen_2026.pdf -f konto_2026.csv -f beleg_laptop.jpg \
  "Bitte E1a für 2026 vorbereiten, Webdesign in Wien, Kleinunternehmer."
```

## Server

`bonko-server` serves every graph in a folder over a WebSocket, to logged-in users. It
speaks plain HTTP (no TLS), so it binds to loopback only.

```sh
export XAI_API_KEY=... TAVILY_API_KEY=...
cargo run -p bonko-server                     # ws://127.0.0.1:8787/ws
```

| Variable | Default | |
|---|---|---|
| `BONKO_ADDR` | `127.0.0.1:8787` | Non-loopback addresses are refused unless `BONKO_ALLOW_REMOTE=1` (then put a TLS proxy in front). |
| `BONKO_DB` | `bonko.db` | SQLite file with the accounts and company profiles. |
| `BONKO_CREATION_GRAPH` | `gruendung_einzelunternehmen` | The graph that founds a company (see below); `none` for no such graph. |
| `BONKO_GRAPHS` | `graphs` | Folder of graph files; the file stem is the graph id. |
| `BONKO_FILES` | `.` | Root folder for `read_file`. |
| `BONKO_ALLOWED_ORIGINS` | loopback | Comma-separated browser origins, e.g. `http://localhost:5173`. Clients without `Origin` (non-browser) are always allowed. |
| `BONKO_MAX_SESSIONS` | `8` | Most open connections. |
| `BONKO_MAX_TURNS` | `150` | Most model calls in one run. A run that reaches it keeps its work (`run_failed` with `resumable`). |
| `BONKO_MAX_DOCUMENT_BYTES` | `1048576` | Most text a document may hold (a PDF's extracted text). |
| `BONKO_MAX_UPLOAD_BYTES` | `16777216` | Largest upload, such as a PDF or an image. |
| `BONKO_BROWSER` | `headless` | `window` opens a visible browser window, where the user logs in to portals, so the agent can fill in forms for them (see below). |
| `BONKO_BROWSER_PROFILE` | temporary | Chromium profile folder kept between conversations (logins, cookies). Only one conversation can use a shared profile at a time. |
| `BONKO_MODEL`, `RUST_LOG` | | Grok model id; log filter. |

Each connection gets its own agent and browser tab, closed with the connection.

HTTP: `GET /health`, `GET /graphs` (`[{id, start, title, steps, creates_company}]`, title of
the start step), `GET /graphs/{id}` (the graph JSON, for drawing it), the account routes
below, `GET /ws` (WebSocket upgrade), `POST /documents` and `DELETE /documents/{id}`. All but
`/health` and `/graphs` need a login.

### Accounts

Each user has a username (3 to 32 letters, digits, `.`, `_`, `-`; unique whatever the case)
and a password (8 to 256 characters, stored as an Argon2id hash).

```sh
curl -i -d '{"username":"ada","password":"…"}' http://127.0.0.1:8787/auth/register
# 201 {"user":{"id":1,"username":"ada","created_at":…},"token":"9f…","expires_at":…}
#     Set-Cookie: bonko_session=9f…; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000
curl -d '{"username":"ada","password":"…"}' http://127.0.0.1:8787/auth/login   # 200, same body
```

The token lasts 30 days. Send it as `Authorization: Bearer <token>`, or let a browser send the
`bonko_session` cookie, which also works for the WebSocket (browsers cannot set headers on
one). The cookie is `SameSite=Strict`: serve the web app from the same site (`localhost` on
any port counts) or through a dev-server proxy. Only the token's SHA-256 hash is stored.

| Route | |
|---|---|
| `POST /auth/register` | `{username, password}` → `201 {user, token, expires_at}`, sets the cookie. |
| `POST /auth/login` | `{username, password}` → `200 {user, token, expires_at}`, sets the cookie. |
| `POST /auth/logout` | Ends this session (`204`) and clears the cookie. Open WebSockets stay open. |
| `GET /me` | `{user, company, creation_graph}`. |
| `GET /me/company` | The company profile. |
| `PUT /me/company` | Replace the whole profile; fields left out become `null`. |
| `PATCH /me/company` | Change the fields given; `null` clears one. |

Errors are `{code, message}`: `400 invalid_username`, `invalid_password`, `bad_request`;
`401 not_logged_in`, `wrong_credentials`; `403 origin_not_allowed`; `409 username_taken`;
`422 invalid_profile`. A login for an unknown username takes as long as one with a wrong
password. There is no limit on login attempts yet.

### Company profile

Every user has one company profile. All fields are optional (`null` = unknown):

`name` (Firmenwortlaut), `owner`, `legal_form`, `stage` (`planned`, `active`, `dormant`,
`closed`), `activity`, `trade` (Gewerbewortlaut), `trade_kind`, `industry`, `founded_on`,
`address`, `state` (Bundesland), `insurance` (SVS group), `tax_number`, `vat_id` (UID),
`small_business` (Kleinunternehmerregelung, boolean), `register_number` (Firmenbuch),
`gisa_number`, `employees` (integer), `notes` (up to 4000 bytes; the others up to 300).

It gets filled in two ways:

- **By hand**, for users who already have a company: `PUT`/`PATCH /me/company` from a form.
- **In a chat**: every graph offers the agent the tool `update_company_profile`, at every step
  and in follow-ups. The agent saves only what the user states or decides, never its own
  assumptions or research; the client gets a `company_updated` frame. The tool cannot rewrite
  `notes`: a stated fact with no field of its own is added as one line (`add_note`), a line
  already there is not added twice, and full notes (4000 bytes) are refused. Only the user edits
  or clears notes, in the form. In the creation graph (`creation_graph` in `GET /me`, marked
  `creates_company` in `GET /graphs`) the agent is told to save each fact of the new company as
  soon as it is settled, with `stage: planned`.

Before every model call, in every graph, the saved profile is put into the system prompt with
the instruction to use it instead of asking again. It is read fresh each time, so a change made
in a form during a conversation reaches the next model call.

### Documents

Grok Build Hackathon Vienna, 18 Dec 2026. The submission needs a public GitHub repo plus a demo of at most 2 minutes.

```sh
AUTH="Authorization: Bearer $TOKEN"
curl -H "$AUTH" --data-binary @report.md 'http://127.0.0.1:8787/documents?name=report.md'
# 201 {"id":"doc_3f…","name":"report.md","format":"text","bytes":5120}
curl -H "$AUTH" --data-binary @q3.pdf 'http://127.0.0.1:8787/documents?name=q3.pdf'
# 201 {"id":"doc_8a…","name":"q3.pdf","format":"pdf","bytes":18233}
curl -H "$AUTH" --data-binary @screenshot.png 'http://127.0.0.1:8787/documents?name=screenshot.png'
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
later run sends them again. A document can be attached for an hour, to any number of messages, by the user who
uploaded it; to anyone else its id is unknown. Refusals: `400` empty, `413` over
`BONKO_MAX_UPLOAD_BYTES` or `BONKO_MAX_DOCUMENT_BYTES`, `415` not UTF-8 text, a PDF, or a PNG
or JPEG image (GIF and WebP are refused), `422` a PDF that can't be read (broken, encrypted, or scanned
without text), `507` the server holds 32 MiB of
documents, `401` no login, `403` a browser origin that may not open the WebSocket either.
`DELETE /documents/{id}` removes one early.

Documents attached in a conversation are also written to a folder of that conversation, under
their names, so the agent's browser can upload them to a form; the folder is removed when the
conversation ends. A PDF is kept as uploaded for this, too, and counts toward the 32 MiB.

### Filling in forms for the user

With `BONKO_BROWSER=window`, the agent can fill in an online form (FinanzOnline, USP, SVS, …)
in a browser window on the user's computer, so run the server there. It always goes:

1. **Show and confirm.** The agent lists every value it will enter and every file it will
   upload, and asks with `ask_user { "confirm": true }`. The run pauses with a `run_paused`
   whose `confirm` is `true`. Only a `message` with `"approve": true` approves it; a client
   shows it as an explicit approve control (the CLI takes a plain `ja`). An answer in words
   declines, for example a correction, and the agent shows the corrected list and asks again.
2. **Log in.** When the portal shows its login (ID Austria), the agent pauses with a plain
   question and the user logs in in the window themselves. The browser never types into
   password or one-time-code fields and changes nothing on the ID Austria and Handy-Signatur
   sites, so the agent can't log in for them.
3. **Fill in.** The agent fills the confirmed values (`fields`, `fill`) and uploads the
   confirmed files (`upload`, from the documents attached in this conversation), then reads
   the form back.
4. **Submit.** Graphs keep submitting in a step of its own, so it needs a second approval:
   the agent shows what the form now holds and asks to submit; only after that does it click
   submit and record the confirmation.

The server enforces the approval: a `browser` call that changes a page (`click`, `type`,
`fill`, `upload`) is refused unless the user approved a confirmation at the current step.
The approval lasts across pauses at that step, such as the login, and ends when the run moves
to another step or the agent asks for a new confirmation. In the library this is
`GraphAgentBuilder::needs_confirmation(Browser::NAME, Browser::changes_page)` with
`Session::approve`.

The approval is per step, not per click: inside an approved step the agent could press a
button it didn't list. Keeping submit in its own step is what puts a second approval in
front of it.

### Picking the graph (auto mode)

A client may leave the graph choice to the server: `start` without a `graph`.

- **A user with no company saved** goes straight into the founding graph
  (`BONKO_CREATION_GRAPH`), without asking the model. The founding is the one flow that is
  started, not picked.
- **Otherwise** the first message, and every new question after a run has finished, goes to a
  router first: one model call that sees each graph's `title` and `description` (see the graph
  files), the message, the names of attached documents and the conversation's last exchange.
  It answers in one of three ways:
  - **A graph** (`graph_chosen` frame): the server opens it, closing the earlier conversation,
    and the run walks it from the start. The new graph is shown the last exchange too, since a
    short message ("und was kostet das?") may refer to it.
  - **`stay`**: the message is a follow-up in the open conversation (as without auto mode).
  - **`none`**: nothing fits (a greeting, an off-topic question, too vague to tell). The router's
    reply comes as the run's `run_finished` answer, often a question that narrows it down.
- **Never routed:** answers to the agent's own questions (`run_paused`), approvals, and the
  first message of the founding conversation the server opened.
- **The founding graph as a pick:** the router may choose it only while the company's `stage`
  is unset or `planned`. Once it is `active`, `dormant` or `closed`, it is not offered.

`start` with a `graph` works as before: that graph, no routing.

### Protocol

Open the WebSocket with the session token (header or cookie); without one the upgrade is
refused with `401`. JSON text frames with a `type` field; at most 64 kB from the client. One run
at a time per connection.

Client → server:

| `type` | Fields | |
|---|---|---|
| `start` | `graph`? | Open a conversation on a graph (replaces an open one); without `graph`, in auto mode (see above). Answered by `ready`. |
| `message` | `text`, `documents`?, `approve`? | The first task, the answer to a `run_paused` question, or a follow-up once a run has finished. `documents`: ids from `POST /documents`. `approve: true` approves a `run_paused` with `confirm` (send it only on the user's explicit approval). |
| `cancel` | | Stop the run in progress. |

Server → client:

| `type` | Fields | |
|---|---|---|
| `ready` | `graph`, `spec`, `auto`, `protocol` (`5`), `company` | The conversation is open; `spec` is the graph, `company` the user's profile. In auto mode `graph` and `spec` are `null` until a `graph_chosen`, except for a user who starts on the founding graph. |
| `run_started` | `run`, `follow_up`, `answer`, `resuming` | `run` numbers the connection's runs from 1. `answer`: the message answers a `run_paused` question. `resuming`: the run continues one that failed with `resumable: true`. |
| `graph_chosen` | `run`, `graph`, `title`, `spec`, `reason` | Auto mode: the run opened this graph for the message and walks it from the start; `reason` is one sentence for the user. |
| `step` | `run`, `id`, `title`, `path` | The run is at a new step (also at the start of a first run). |
| `text_delta` | `run`, `text` | Streamed model text. |
| `tool_start` | `run`, `id`, `name`, `args` | A tool call starts (`next_step`, `reenter_step` and `ask_user` included). |
| `tool_end` | `run`, `id`, `name`, `ok`, `output`, `truncated` | Its result, cut to 4 kB. |
| `retry` | `run`, `turn` | The model's turn was sent back; discard its streamed text. |
| `company_updated` | `run`, `company` | The agent saved company facts; `company` is the whole profile now. Follows the tool's `tool_end`. |
| `run_finished` | `run`, `answer`, `path`, `reentered`, `usage` | `reentered` is the step a follow-up went back to, or `null`. |
| `run_paused` | `run`, `question`, `confirm`, `path` | The run asks the user something; the next `message` is the answer and continues at `path`'s last step. With `confirm`, the question asks the user to approve an action: offer to approve (`approve: true`) or to answer in words, which declines. |
| `run_failed` | `run`, `code`, `message`, `resumable` | `code`: `cancelled`, `stopped` (a step's `max_turns` plus two calls to move on), `max_turns`, `unfinished`, `model`, `routing` (auto mode: no graph could be picked). `resumable: true` (after `stopped`, `max_turns`, `unfinished`): the run's work is kept, and the next message (such as "weiter") continues at the step it stopped at. Otherwise the message is not kept; send it again to retry. |
| `error` | `code`, `message` | A refused frame: `bad_message`, `unknown_graph`, `unknown_document`, `not_started`, `busy`, `idle`, `agent_unavailable`, `nothing_to_approve`, `auto_unavailable`. The connection stays open. |

From a web page on the same site, after logging in (the cookie goes along):

```js
await fetch("/auth/login", { method: "POST", body: JSON.stringify({ username, password }) });
const ws = new WebSocket("ws://127.0.0.1:8787/ws");
ws.onopen = () => ws.send(JSON.stringify({ type: "start" })); // the server picks the graph
ws.onmessage = ({ data }) => {
  const f = JSON.parse(data);
  if (f.type === "ready") ws.send(JSON.stringify({ type: "message", text: "Ich will ... gründen." }));
  if (f.type === "graph_chosen") showGraph(f.spec, f.reason);
  if (f.type === "text_delta") answerEl.textContent += f.text;
  if (f.type === "step") highlightStep(f.id);
  if (f.type === "run_paused") showQuestion(f.question); // answer with a `message`
  if (f.type === "company_updated") showCompany(f.company);
};
```

Percept-1 hears the founder and sees their screen or camera while the deterministic graph decides the branch.

```sh
cargo run -p bonko-cli -- register ada         # or: login ada (asks for the password)
cargo run -p bonko-cli -- company set name="Alpha Webdesign" state=Wien employees=0
cargo run -p bonko-cli -- company              # show it; `company clear` empties it
cargo run -p bonko-cli -- graphs
cargo run -p bonko-cli -- "Ich will meine erste Mitarbeiterin einstellen."   # the server picks the graph
cargo run -p bonko-cli -- --graph gruendung_einzelunternehmen "Ich will in Wien als Webdesignerin starten."
cargo run -p bonko-cli -- -g gruendung_einzelunternehmen -f businessplan.md "Prüf meinen Plan."
```
## Legal

Bonkoai offers guidance and drafts only. Austrian tax advice is a reserved profession under the WTBG.

`register` and `login` keep the session token per server in
`~/.config/bonko/sessions.json` (mode 600); `BONKO_TOKEN` overrides it, `BONKO_PASSWORD`
skips the password prompt, and `logout` ends the session. `company set KEY=VALUE…` patches
the profile (`null` clears a key); chats show `✓ saved to your company profile` when the agent
saves facts.

## Tools
The spoken demo script is in [DEMO.md](DEMO.md).

Public repo name: `bonkoai`. Local checkout directory: `bankoai`.

## Custom text harness

The `crates/` workspace includes the Grok graph agent, Tavily tools, researched founding graph, WebSocket server, and CLI from `main`. This owns text AI; the Mazed worker owns voice and vision.
See [the harness documentation](docs/CUSTOM_HARNESS.md) for its API, protocol, and setup. When running both stacks, set `BONKO_ADDR=127.0.0.1:8789` and point clients to `ws://127.0.0.1:8789/ws`; port 8787 belongs to the deterministic voice engine.

## Gmail for the Rust assistant

See [Connect Gmail](docs/GMAIL_MCP.md) for per-user Google authorization, inbox search, reading, drafts and reviewed sending in `bonko-server`.
