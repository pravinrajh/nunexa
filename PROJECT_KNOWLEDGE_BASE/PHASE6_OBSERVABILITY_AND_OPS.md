# Phase 6 — Observability & operations

## Correlation

- `X-Request-Id` on API responses (`getOrCreateRequestId`)
- Job IDs and workflow run IDs in structured logs / events
- Webhook `X-Delivery-Id`

## Ops overview

Internal auth required (`X-Internal-Secret`):

- `GET|POST /api/internal/ops`  
  Actions: `sweep`, `retention`, `webhooks`, `reconcile`, `overview`

Overview fields (no document contents):

- `jobs_active`, `jobs_failed_24h`
- `webhook_deliveries_pending`, `webhook_deliveries_dead`
- `webhooks_disabled`

## Alerting foundations

Operators should alert on:

- Rising `webhook_deliveries_dead` / auto-disabled webhooks
- `jobs_failed_24h` spikes
- Stuck sweeper updates (`STUCK_JOB`)
- Billing reconciliation findings (`reconcile`)
- Health `503` from `/api/health`

No separate monitoring SaaS is bundled; wire these signals into your existing pager.
