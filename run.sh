#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

export PORT="${PORT:-8796}"
export HOST="${HOST:-127.0.0.1}"
export PYTORCH_ENABLE_MPS_FALLBACK=1

free_port() {
  local p="$1"
  local pids
  pids="$(lsof -ti "tcp:${p}" -sTCP:LISTEN 2>/dev/null || true)"
  if [[ -n "$pids" ]]; then
    echo "[video-studio] Stopping existing process on :${p} (PID: ${pids//$'\n'/, })..."
    echo "$pids" | xargs kill 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      if ! lsof -ti "tcp:${p}" -sTCP:LISTEN >/dev/null 2>&1; then
        return 0
      fi
      sleep 0.2
    done
    pids="$(lsof -ti "tcp:${p}" -sTCP:LISTEN 2>/dev/null || true)"
    if [[ -n "$pids" ]]; then
      echo "[video-studio] Force-stopping PID ${pids//$'\n'/, } on :${p}..."
      echo "$pids" | xargs kill -9 2>/dev/null || true
      sleep 0.2
    fi
  fi
}

free_port "$PORT"

if [[ "${1:-}" == "--dev" ]]; then
  free_port 8797
  echo "[video-studio] Starting dev mode: Node server (:${PORT}) + Vite HMR (:8797)"
  npx tsx watch server/index.ts &
  SERVER_PID=$!
  trap 'kill "$SERVER_PID" 2>/dev/null || true' EXIT INT TERM
  npx vite --port 8797
  exit 0
fi

if [[ ! -d "dist" ]]; then
  echo "[video-studio] Building frontend bundle (dist/)..."
  npm run build
fi

echo "[video-studio] Serving Video Studio Suite on http://${HOST}:${PORT}/"
exec npx tsx server/index.ts
