# 15 — Deployment & Infrastructure

> **Confidence:** High — Verified from `docker-compose.yml`, `netlify.toml`, `.github/workflows/pages.yml`, `.env.example`, `prisma/migrations/`, `apps/web/src/backend/{storage,rate-limit,logger,http}*`, `apps/worker/app/{storage,logging_utils}.py`, `scripts/migrate_storage_to_s3.mjs`, and `scripts/db_audit_duplicates.mjs` (`2026-12-02`, post-Phase 2).

---

## 1. Current Infrastructure Topology

| Component | Local Development | Current Public Deploy | Production Architecture (Phase 2 Ready) |
|---|---|---|---|
| **Static Brand Mirror (`site/`)** | `python3 -m http.server 8080` | **GitHub Pages** (`.github/workflows/pages.yml`) | Optional marketing landing |
| **Web + API (`apps/web`)** | `npm run dev` on `:3000` | Configured for Netlify Node (`netlify.toml`) | Independent Next.js Node deployment (Netlify / Fly / Railway / Render) |
| **Worker (`apps/worker`)** | `uvicorn app.main:app --reload --port 8000` | None (not deployable on serverless) | Dedicated always-on Python container (`tesseract-ocr` + `boto3` + `psycopg`) |
| **Database** | `docker compose up -d` (`postgres:16-alpine` on `:5432`) | None live | Managed PostgreSQL (`prisma migrate deploy` via `prisma/migrations/`) |
| **Shared File Storage** | `STORAGE_PROVIDER=local` (`./.tmp/uploads`) | Local dev only | **Cloudflare R2** (preferred, zero-egress) or **AWS S3** (`STORAGE_PROVIDER=r2|s3`, fail-closed in prod) |
| **Distributed Rate Limit** | `RATE_LIMIT_PROVIDER=memory` | In-memory dev only | **Upstash Redis REST** (ideal for serverless/multi-region) or **TCP Redis** (`ioredis`) (fail-closed in prod) |
| **Scheduled Ops** | Manual `./scripts/ops_cron.sh` | None | Cron every 15–30 min hitting `POST /api/internal/ops` with `X-Internal-Secret` |

---

## 2. Phase 2 Production Infrastructure Summary

1. **Shared Cloud Object Storage (`apps/web/src/backend/storage/` & `apps/worker/app/storage.py`):**
   - Clean `StorageProvider` abstraction (`LocalStorageProvider`, `S3StorageProvider` supporting both AWS S3 and Cloudflare R2 via `@aws-sdk/client-s3` + `boto3` / pure-stdlib AWS SigV4 fallback).
   - Persistent object keys scoped cleanly: `uploads/org_{organizationId}/{jobId}/{safeName}` (org) or `uploads/guest_{guestSessionId}/{jobId}/{safeName}` (guest). Never stores absolute filesystem paths or permanent public URLs.
   - Private download routes (`GET /api/jobs/[id]/file`, `GET /api/v1/extractions/[id]/file`) enforce strict tenant/guest authorization (`401`/`404`/`410` after deletion) and return either short-lived presigned URLs (`?mode=url`, clamped to `30..300s`, default `120s`) or `private, no-store` streamed bytes.
   - Production fails closed (`StorageConfigurationError` `503`) if `STORAGE_PROVIDER` is unset or `local` (unless `ALLOW_LOCAL_STORAGE_IN_PROD=true`).
   - Idempotent local-to-S3/R2 migration tool (`scripts/migrate_storage_to_s3.mjs` + `backend/storage-migration.ts`) supports `--dry-run`, `--canonicalize-keys`, `--delete-local`, verifying size & SHA-256 integrity before updating `Job.storageKey` or pruning local files. Legacy local fallback remains enabled by default (`ALLOW_LEGACY_LOCAL_FALLBACK=true`).

2. **Distributed Rate Limiting (`apps/web/src/backend/rate-limit/`):**
   - Provider interface (`MemoryRateLimitProvider` dev/test, `UpstashRedisRateLimitProvider` via REST atomic Lua `EVAL`, `TcpRedisRateLimitProvider` via `ioredis` atomic Lua `EVAL`).
   - Production fails closed (`RateLimitConfigurationError`) if Redis/Upstash is unconfigured (never silently falls back to local `Map`). Explicit per-endpoint failure policies (`fail_closed` on signup, login, guest uploads, job confirm, billing checkout/confirm, webhook registration, API key management, `/api/v1/*` mutations; `fail_open` on read-only endpoints & Razorpay webhook ingestion).
   - Trusted proxy IP extraction (`TRUSTED_PROXY_MODE=none|netlify|cloudflare|xff`, `TRUSTED_PROXY_COUNT`) prevents `X-Forwarded-For` header spoofing. All Redis rate-limit identifiers are HMAC-SHA256 hashed (`RATE_LIMIT_KEY_SALT`) so raw IPs, emails, cookies, and API tokens never enter Redis or logs.

3. **Database Migrations (`prisma/migrations/`):**
   - Baseline `20261202000000_init_baseline` + reliability indexes `20261202000001_reliability_indexes` + **Phase 3 financial integrity** `20261202000002_phase3_financial_integrity` (`CreditLot`, `QuotaReservation`, `PaymentEvent`, UsageLedger immutability trigger, unique payment refs, non-destructive CreditLot backfill).
   - Root scripts: `npm run db:migrate:deploy` and `npm run db:migrate:status`.
   - **Phase 3 production migration steps:**
     1. Read-only audit: `DATABASE_URL=... node scripts/db_audit_duplicates.mjs` (must report `safeForPhase3Migration: true`; halts on duplicate Razorpay IDs / negative balances).
     2. Deploy: `DATABASE_URL=... npm run db:migrate:deploy`.
     3. Optional dry-run then apply backfill: `node scripts/backfill_phase3_billing.mjs` then `--apply`.
     4. Read-only reconcile: `node scripts/reconcile_billing.mjs` (repairs only via `--via-http --execute-repair --reason="..."`).
     5. Live concurrency proof: `TEST_DATABASE_URL=... cd apps/web && npm run test:pg`.
   - **Adopting baseline on an existing `db push` database:**
     1. Run read-only duplicate audit first: `DATABASE_URL=... node scripts/db_audit_duplicates.mjs`.
     2. Mark baseline applied without touching existing tables: `DATABASE_URL=... ./apps/web/node_modules/.bin/prisma migrate resolve --applied 20261202000000_init_baseline --schema=prisma/schema.prisma`.
     3. Apply new additive index migration safely: `DATABASE_URL=... ./apps/web/node_modules/.bin/prisma migrate deploy --schema=prisma/schema.prisma`.
     4. **Rollback:** Never run `prisma migrate reset` on production. To roll back `20261202000001_reliability_indexes`, execute `DROP INDEX IF EXISTS ...` for the 7 new indexes and `prisma migrate resolve --rolled-back 20261202000001_reliability_indexes`.

4. **Remaining Infrastructure Gaps (Outside Phase 2 Scope):**
   - No `Dockerfile` for `apps/web` or `apps/worker` (`docker-compose.yml` defines Postgres only).
   - Dual `package-lock.json` remains at repo root and `apps/web/`.
   - **Phase 6:** CI workflow `.github/workflows/ci.yml` runs `apps/web` unit/integration tests on PRs; ops cron should include `webhooks` drain.

---

## 3. Environment Variables Reference (Verified from Code + `.env.example`)

| Variable | Service(s) | Required in Prod? | Notes |
|---|---|---|---|
| `DATABASE_URL` | Web + Worker | **Yes** | PostgreSQL connection string (worker strips `?schema=public`) |
| `NEXTAUTH_SECRET` | Web | **Yes** | Dedicated to NextAuth JWT signing |
| `NEXTAUTH_URL` | Web (+ fallback `WEB_URL`) | **Yes** | Public web origin (sets secure cookies) |
| `WORKER_URL` | Web | **Yes** | Worker base URL for push triggers |
| `WEB_URL` | Worker (`notify.py`) | **Yes (if split)** | Callback URL back to `POST /api/internal/job-events` |
| `INTERNAL_JOB_EVENT_SECRET` | Web + Worker + Ops | **Critical** | Dedicated `X-Internal-Secret` (`503` if unset) |
| `NUNEXA_ENV` | Worker | Recommended | Set `production` on Python worker container if `NODE_ENV` isn't set |
| `STORAGE_PROVIDER` | Web + Worker | **Critical** (`r2` \| `s3`) | Production fails closed if `local` or unset (unless `ALLOW_LOCAL_STORAGE_IN_PROD=true`) |
| `STORAGE_BUCKET` | Web + Worker | **Critical** (`r2`/`s3`) | Target S3/R2 bucket name |
| `STORAGE_ENDPOINT` | Web + Worker | **Critical for R2** | e.g., `https://<account_id>.r2.cloudflarestorage.com` |
| `STORAGE_REGION` | Web + Worker | Yes (`r2`=`auto`) | Falls back to `AWS_REGION` (`auto` for R2, `us-east-1` for S3) |
| `STORAGE_ACCESS_KEY_ID` / `STORAGE_SECRET_ACCESS_KEY` | Web + Worker | **Critical** (`r2`/`s3`) | Server-only IAM/R2 token (also reads `AWS_*` fallback) |
| `STORAGE_FORCE_PATH_STYLE` | Web + Worker | No | Defaults `true` when `STORAGE_ENDPOINT` is set |
| `STORAGE_SIGNED_URL_TTL_SECONDS` | Web | No | Clamped `[30, 300]`, default `120` |
| `ALLOW_LEGACY_LOCAL_FALLBACK` | Web + Worker | No | Default `true` during migration transition; set `false` after migration completes |
| `LOCAL_UPLOAD_DIR` | Web + Worker | Dev / migration | Default `./.tmp/uploads` |
| `MAX_UPLOAD_BYTES` | Web | No | Default `10485760` (10 MB) |
| `RATE_LIMIT_PROVIDER` | Web | **Critical** (`upstash` \| `redis`) | Production fails closed if `memory`/unset without `ALLOW_IN_MEMORY_RATE_LIMIT_IN_PROD=true` |
| `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` | Web | If `upstash` | Auto-detected if both set |
| `REDIS_URL` | Web | If `redis` | TCP Redis/TLS `rediss://...` via `ioredis` |
| `RATE_LIMIT_KEY_SALT` | Web | Recommended | HMAC salt for hashed rate-limit keys |
| `TRUSTED_PROXY_MODE` / `TRUSTED_PROXY_COUNT` | Web | **Yes (behind proxy)** | `none` \| `netlify` \| `cloudflare` \| `xff`; default `none` ignores spoofable `X-Forwarded-For` |
| `RL_*_LIMIT` / `RL_*_WINDOW_SEC` | Web | No | Optional policy overrides (see `.env.example`) |
| `LOG_LEVEL` / `LOG_STACKS` | Web + Worker | No | `debug`\|`info`\|`warn`\|`error` (default `info`); `LOG_STACKS=false` hides stacks in prod |
| `GEMINI_API_KEY` / `GEMINI_MODEL` / `EXTRACTOR_FALLBACK_CHAIN` | Worker only | Yes (for AI) | Never expose to web/frontend |
| `RAZORPAY_KEY_ID` / `SECRET` / `RAZORPAY_WEBHOOK_SECRET` | Web | **Critical** (paid) | Prod checkout & all webhooks fail closed (`503`) if missing |
| `ALLOW_LOCAL_WEBHOOKS` / `ALLOW_TEST_BILLING` | Web | Dev only | Ignored when `NODE_ENV=production` |
| `STUCK_JOB_MINUTES` | Web | No | Default `30` |
| `WEBHOOK_DISABLE_AFTER_FAILURES` | Web | No | Auto-disable webhook after N consecutive failures (default `8`) |
| `AI_COST_INPUT_PAISE_PER_1K` / `AI_COST_OUTPUT_PAISE_PER_1K` / `AI_COST_OCR_PAISE_PER_PAGE` / `AI_COST_RULES_FLAT_PAISE` | Web | No | Estimated AI economics rates (not provider invoices) |

### Phase 6 migration

```bash
DATABASE_URL=... npx prisma migrate deploy --schema=prisma/schema.prisma
# Applies 20261202000003_phase6_platform_scale (additive tables/columns only)
```

Cron recommendation: `POST /api/internal/ops` with `{"actions":["sweep","retention","webhooks"]}` every 1–5 minutes.
