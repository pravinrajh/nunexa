# Phase 6 — Platform Audit

> **Date:** 2026-12-02 · Verified against source (not prior reports alone)

## 1. Existing capabilities

| Area | Status |
|---|---|
| Org tenancy + job-access | Exists (`admin`/`member`/`api`) |
| Guest isolation | Exists |
| Billing CreditLot/QuotaReservation | Exists (Phase 3) |
| Extraction intelligence | Exists (Phase 4) |
| Product UX shell | Exists (Phase 5) |
| Sync webhooks + HMAC + SSRF | Exists |
| Ops sweep/purge/reconcile | Exists |
| Retention fields + purge | Exists |
| Rate limit + request IDs | Exists |
| Idempotency on job create / checkout | Exists |

## 2. Confirmed gaps

| Gap | Severity |
|---|---|
| No webhook outbox / retries / delivery history | High |
| No durable platform event log | High |
| No workflow engine | High (product goal) |
| Roles missing viewer; no invites | Medium |
| API list pagination; `/v1/templates/{id}` | Medium |
| No CI workflow for tests | Medium |
| OpenAI extractor | Low (Phase 4 deferred) |
| No measured load/DR validation env | Medium |

## 3. Bottlenecks

- Sync webhook delivery blocks job-events path
- Worker single-poll loop (concurrency open)
- Hard `take` caps without cursors

## 4. Security / scale concerns

- Cross-tenant access currently enforced — must not regress
- Override webhook URLs unsigned — document + keep SSRF checks
- Fake success on webhook failure today (only lastResponseCode)

## 5. Reuse

`job-access`, `api-auth` scopes, `webhooks.signWebhookPayload`, `deliverSafeWebhook`, `ops.ts`, `job-events`, worker `notify.py`, Phase 3 ledger.

## 6. Implementation order (this phase)

1. Audit ✓  
2. RBAC helpers + viewer + members/invites APIs  
3. PlatformEvent + WebhookDelivery outbox + ops drain  
4. Workflow definitions/runs + built-in presets  
5. API pagination + template-by-id + docs  
6. Processing cost metrics endpoint  
7. Ops overview + retention settings + DR docs  
8. CI + regression + Phase 6 report  

## 7. Risks

- Schema growth requires migrate deploy  
- FakeDb may not cover new tables — add targeted unit tests with mocks  
- Workflow must not bypass quota/billing  
