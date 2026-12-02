# Phase 6 — Data retention & privacy readiness

## Implemented technical controls

| Control | Implementation |
|---|---|
| Org retention days | `Organization.retentionDays` via `GET/PATCH /api/org/settings` |
| Job retention deadline | `Job.retentionUntil` set on completion |
| Purge sweeper | `purgeExpiredExtractions()` clears extracted payloads + lingering originals |
| Soft forget | `POST /api/jobs/{id}/forget` — clears content; keeps job shell + billing/audit |
| Deleted originals | File routes return `410 ORIGINAL_DELETED` |
| Audit trail | Soft-delete + retention changes write `AuditLog` |

## Not claimed as legal compliance

Technical controls **do not** equal DPDP Act compliance. Legal/contractual requirements (notice, consent, DPO, cross-border transfer agreements, grievance redressal) need separate organisational review.

## Retention of financial records

UsageLedger, PaymentEvent, CreditLot, Subscription rows are **not** purged by document retention jobs.

## Account / org deletion

Full hard-delete of organisations/users is **not** automated in Phase 6 (deferred — requires explicit operator playbook to avoid destroying financial history). Soft-delete of document content is supported.
