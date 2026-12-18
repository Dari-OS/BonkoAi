#!/usr/bin/env bash
# Starts bonko-server (backend) and the frontend, then opens the chat UI.
set -euo pipefail
cd "$(dirname "$0")"

set -a; source .env; set +a

echo "Starting bonko-server on 127.0.0.1:8787 …"
cargo run -p bonko-server &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null || true' EXIT INT TERM

until curl -sf http://127.0.0.1:8787/health >/dev/null; do
  kill -0 "$SERVER_PID" 2>/dev/null || { echo "bonko-server stopped, see the log above."; exit 1; }
  sleep 1
done
echo "bonko-server is up."

cd frontend
[ -d node_modules ] || npm ci
VITE_USE_MOCKS=false npm run dev -- --open '/?view=workspace'
