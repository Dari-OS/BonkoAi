# Bonkoai

Bonkoai is an English voice assistant that walks a foreign founder through registering an Austrian sole proprietorship (Einzelunternehmen, freies Gewerbe) and drafts the checklist. It is not a licensed Steuerberater. The founder files GISA, NeuFöG, Verf24/FinanzOnline and SVS themselves.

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
- `graphs/e1_aus_belegen.json`: works from attached documents (receipts and invoices as PDF or
  photo, bank exports as UTF-8 CSV) and produces the E1a/E1 (and U1) values for tax year 2026,
  ready to type into FinanzOnline; it files nothing. When documents are missing it ends at an
  `…_unterlagen_anfordern` step that lists them and names the step to re-enter on the
  follow-up. Kennzahlen are from the 2025 forms until the 2026 ones are published.

```sh
# with bonko-server running:
cargo run -p bonko-cli -- --graph e1_aus_belegen \
  -f rechnungen_2026.pdf -f konto_2026.csv -f beleg_laptop.jpg \
  "Bitte E1a für 2026 vorbereiten, Webdesign in Wien, Kleinunternehmer."
```

## Hackathon

Grok Build Hackathon Vienna, 18 Dec 2026. The submission needs a public GitHub repo plus a demo of at most 2 minutes.

Judging:

| Criterion | Points |
| --- | ---: |
| Agent capability | 30 |
| Usefulness | 25 |
| Use of Grok Build | 15 |
| Creativity | 15 |
| Demo | 15 |

Percept-1 hears the founder and sees their screen or camera while the deterministic graph decides the branch.

## Legal

Bonkoai offers guidance and drafts only. Austrian tax advice is a reserved profession under the WTBG.

The spoken demo script is in [DEMO.md](DEMO.md).

Public repo name: `bonkoai`. Local checkout directory: `bankoai`.

## Custom text harness

The `crates/` workspace includes the Grok graph agent, Tavily tools, researched founding graph, WebSocket server, and CLI from `main`. This owns text AI; the Mazed worker owns voice and vision.
See [the harness documentation](docs/CUSTOM_HARNESS.md) for its API, protocol, and setup. When running both stacks, set `BONKO_ADDR=127.0.0.1:8789` and point clients to `ws://127.0.0.1:8789/ws`; port 8787 belongs to the deterministic voice engine.
