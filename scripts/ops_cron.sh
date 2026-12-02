#!/usr/bin/env bash
# P6 ops cron — stuck job sweeper + retention purge
# Usage: WEB_URL=http://localhost:3000 INTERNAL_JOB_EVENT_SECRET=... ./scripts/ops_cron.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [[ -f "$ROOT/.env" ]]; then
  # shellcheck disable=SC1091
  set -a
  # load only simple KEY=VAL lines
  source <(grep -E '^(INTERNAL_JOB_EVENT_SECRET|INTERNAL_SERVICE_SECRET|WEB_URL|NEXTAUTH_URL)=' "$ROOT/.env" | sed 's/\r$//')
  set +a
fi
BASE="${WEB_URL:-${NEXTAUTH_URL:-http://localhost:3000}}"
SECRET="${INTERNAL_JOB_EVENT_SECRET:-${INTERNAL_SERVICE_SECRET:-}}"
if [[ -z "$SECRET" ]]; then
  echo "Set INTERNAL_JOB_EVENT_SECRET" >&2
  exit 1
fi
curl -sS -X POST "$BASE/api/internal/ops" \
  -H "Content-Type: application/json" \
  -H "X-Internal-Secret: $SECRET" \
  -d '{"actions":["sweep","retention"]}'
echo
