#!/usr/bin/env bash
# Quick local sanity check for Nunexa P0
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== Docker Postgres =="
docker compose ps || true

echo "== Worker health (if running) =="
curl -sf http://localhost:8000/health && echo || echo "(worker not up — start with uvicorn)"

echo "== Web (if running) =="
curl -sf -o /dev/null -w "web HTTP %{http_code}\n" http://localhost:3000 || echo "(web not up — npm run dev in apps/web)"

echo "Done."
