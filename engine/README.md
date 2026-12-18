# bonkoai-engine

Deterministischer HTTP-Dienst für den Gründungspfad eines österreichischen
Einzelunternehmens (freies Gewerbe, Einnahmen-Ausgaben-Rechnung,
Kleinunternehmerregelung). Kein Sprachmodell. Der Voice-Agent ist der Client.

## Start

```bash
cd engine
cargo run --release
```

Der Prozess bindet `127.0.0.1:8787`.

```bash
ENGINE_MODE=http
ENGINE_URL=http://127.0.0.1:8787
```

Tests: `cargo test`.

## Routen

Jede erfolgreiche Antwort ist ein `SessionState`. `value` ist immer ein String
und wird nach `value_type` des aktuellen Schritts gelesen.

- `POST /v1/sessions` — Body `{"room_name": "..."}`, neue Sitzung im Speicher.
- `GET /v1/sessions/{id}` — Sitzung lesen. Unbekannt: 404 `{"error": "..."}`.
- `POST /v1/sessions/{id}/answers` — Body `{"fact": "...", "value": "..."}`.
- `POST /v1/sessions/{id}/back` — Body `{"node_id": "..."}`, Frage erneut stellen.
- `POST /v1/sessions/{id}/documents` — Body `{}`. Nur wenn der Pfad fertig ist.

Validierungsfehler: 400 `{"error": "..."}`.

CORS erlaubt `http://localhost:5173` und `http://127.0.0.1:5173`.
