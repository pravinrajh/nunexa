# Phase 6 — Events & webhook outbox

## Durable events

`PlatformEvent` stores org-scoped domain events with:

- `eventType`, `eventVersion`, `idempotencyKey` (unique)
- Safe payload JSON (strips `preview_markdown` / storage keys)

Recorded via `recordPlatformEvent()` in `apps/web/src/backend/events.ts`.

## Delivery outbox

`WebhookDelivery` rows are enqueued only when a **new** platform event is created (idempotent retries do not duplicate deliveries).

`processWebhookDeliveryBatch()` (ops + best-effort after enqueue):

- Bounded attempts (default 5)
- Exponential backoff (1m → 30m cap)
- HMAC `X-Signature` = `sha256=<hmac(secret, `${timestamp}.${rawBody}`)>`
- `X-Timestamp`, `X-Delivery-Id`, `X-Event-Type`
- SSRF-safe delivery via `deliverSafeWebhook`
- Auto-disable webhook after `WEBHOOK_DISABLE_AFTER_FAILURES` (default 8) consecutive failures

## Ops

`POST /api/internal/ops` actions include `webhooks` and `overview`.

## Org APIs

- `GET /api/v1/webhooks/deliveries` — delivery history (cursor pagination)
- `POST /api/v1/webhooks/deliveries/{id}/retry` — manual retry
- `PATCH /api/v1/webhooks/{id}` — enable/disable / update event subscriptions
