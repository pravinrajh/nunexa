# Phase 6 — Backup & disaster recovery

## Current infrastructure assumptions

Nunexa typically runs as:

- Managed PostgreSQL (Neon / RDS / equivalent)
- Object storage (S3-compatible) for originals
- Web app (Netlify / Node) + Python worker + queue/poller

## Realistic objectives (targets, not measured SLAs)

| Objective | Target guidance | Status |
|---|---|---|
| RPO (DB) | ≤ 24h with provider daily backups; ≤ 5–15m if PITR enabled | **Depends on provider config — not validated in this repo** |
| RTO (app) | Redeploy web + worker from git + migrate ≤ 2h | **Documented procedure only** |
| RPO (objects) | Storage versioning / cross-region copy if enabled | **Operator-dependent** |

Do **not** treat these as achieved SLOs without measuring in your environment.

## Recovery checklist (non-destructive)

1. Confirm DB backup restore into a **disposable** database.
2. Point a staging `DATABASE_URL` at the restore; run `prisma migrate status`.
3. Verify `/api/health` and a sample org-scoped job fetch.
4. Confirm storage credentials can `HeadObject` a known key from backup/versioning.
5. Re-drive stuck jobs via ops sweeper; do not invent success states.
6. Drain webhook outbox (`actions: ["webhooks"]`).

## Rollback

- App: redeploy previous release artifact.
- DB: Phase 6 migration is additive (`CREATE` / `ADD COLUMN IF NOT EXISTS`) — forward-fix; do not drop Phase 6 tables in production without a backup.

## Safe validation

Recovery drills must use disposable environments. Never run destructive restores against production.
