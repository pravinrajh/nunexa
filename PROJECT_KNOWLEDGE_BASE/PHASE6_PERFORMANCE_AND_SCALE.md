# Phase 6 — Performance & scale notes

## Controlled testing stance

No uncontrolled load tests were run against production in Phase 6.

Unit/integration coverage exercises concurrency-sensitive paths via FakeDb (quota, events idempotency) and existing Phase 2/3 suites.

## Known bottlenecks (code audit)

| Area | Observation | Mitigation in Phase 6 |
|---|---|---|
| Sync webhooks blocking job-events | Previously inline HTTP | Durable outbox + bounded drain |
| Hard `take` caps | Lists capped without cursors | Cursor pagination on extractions / runs / deliveries |
| Worker single-poll | Horizontal scale via multiple workers | Documented; concurrency still operator-tuned |
| Unbounded retries | Risk of storms | Delivery `maxAttempts`, webhook auto-disable |

## Recommended production starting point

- 2+ web instances behind LB
- 2+ workers with shared DB + storage
- Redis (or equivalent) for rate-limit backend when available
- Cron hitting `/api/internal/ops` every 1–5 minutes (`sweep`, `retention`, `webhooks`)
- Postgres connection pooling (PgBouncer / provider pooler)

## Measured capacity

**Not run** in this phase for multi-tenant load / large multi-page soak. Treat as future work with a disposable staging environment.
