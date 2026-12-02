# Performance Audit (`audits/performance-audit.md`)

> **Scope:** Frontend load/render performance, API request latency, database indexing & N+1 queries, worker CPU/memory utilization, caching, and concurrency bottlenecks.  
> **Confidence:** High — Verified from static analysis of all hot paths.

---

## Top Performance & Scalability Bottlenecks

| Rank | Severity | Component / File | Finding & Evidence | Quantified / Expected Impact |
|---|---|---|---|---|
| **1** | **High** | Worker Image Deskew (`apps/worker/app/image_preprocess.py:56-88`) | `_estimate_skew_degrees` loops up to 31 rotations (`-4..4` step `0.5`, then `-12..12`) calling `list(rotated.getdata())` + Python row `sum()` loops over `400px`-wide bitmaps. | ~200–800ms pure-Python CPU burn per image; blocks worker thread during camera uploads. Vectorizing via `numpy` reduces this ~20–50×. |
| **2** | **High** | Worker Serial Poll Loop (`apps/worker/app/main.py:261-277`) | `_poll_loop` invokes `await asyncio.to_thread(_process_parse, claimed)` sequentially (`continue`), stalling queue draining behind one slow OCR or LLM job. | Queue throughput capped at 1 job per OCR+LLM cycle (~5–20s) whenever push triggers fail/miss. |
| **3** | **High** | Synchronous Webhook Dispatch (`apps/web/src/backend/webhooks.ts:69-75`) | `/api/internal/job-events` awaits `fetch()` (`10s` timeout each) sequentially across every matching webhook before replying to worker `notify.py` (`15s` timeout). | Slow or dead customer webhook blocks `notify.py` until worker HTTP request times out; 2+ slow hooks time out `/api/internal/job-events`. |
| **4** | **High** | `Prefer: wait=N` DB Polling Loop (`apps/web/src/app/api/v1/extractions/route.ts:15-24`) | Holds API request open up to 30s running `db.job.findFirst` every `750ms` (**up to 40 queries per HTTP request**). | Exhausts serverless timeouts & DB connection pool under concurrent B2B API bursts. |
| **5** | **Medium** | Unpooled Postgres in Worker (`apps/worker/app/db.py:23-26`) | Opens/closes a fresh `psycopg.connect` connection on every `claim`, `update_job`, `lookup_memory`, `upsert_memory`, and `_merge_template_fields` (~6–8 connects per job!). | Adds TLS handshake overhead (~50–150ms × 8) against remote Neon/RDS Postgres and risks hitting max connection limits. |
| **6** | **Medium** | `ensurePlansSeeded()` Hot-Path Queries (`apps/web/src/backend/plans.ts:61-106`) | Runs up to 5 sequential `db.plan.findUnique` queries on **every** `getPlanByCode` / `assertAuthQuota` / `billing/status` request. | Unnecessary 5+ round-trips per upload & dashboard load. |
| **7** | **Medium** | Missing Composite DB Indexes (`prisma/schema.prisma:134-136`) | `Job` has single-column indexes on `status` and `createdAt`, lacking `(status, createdAt)` for `FOR UPDATE SKIP LOCKED` and `(organizationId, channel, createdAt)` for listings; also missing `(retentionUntil)` for `purgeExpiredExtractions`. | Degrades from index-only scan to sort/filter scans as `Job` exceeds 50k–100k rows. |
| **8** | **Medium** | JS In-Memory Ledger Aggregation (`apps/web/src/backend/usage.ts:57-83`) | `usageByTemplate` fetches up to `5000` `UsageLedger` rows into Node memory and iterates in JS rather than using Postgres `GROUP BY`. | High memory churn and wasted bandwidth per `/api/v1/usage` or Settings load. |
| **9** | **Medium** | Unbounded Rate-Limit `Map` (`apps/web/src/backend/rate-limit.ts:5`) | `buckets` map never deletes inactive identities (`key:*` / `user:*`). | Slow heap leak over long-lived Node process uptime; ineffective across multi-instance serverless functions. |
| **10** | **Low-Med** | Redundant Session DB Lookup (`apps/web/src/backend/auth.ts:43-58`) | Every `getServerSession` runs `db.organizationMember.findFirst` + `include: { organization: true }` instead of caching `organizationId`/`role` in JWT token (with periodic revalidation). | Adds an extra DB round-trip to every authenticated UI API call. |
| **11** | **Low** | Whole-File Memory Buffering (`jobs/route.ts:94`, `v1/extractions/route.ts:80`) | `Buffer.from(await file.arrayBuffer())` holds full 10–50MB uploads in V8 heap before writing disk/S3. | Increases peak RSS under concurrent multi-page uploads. |
| **12** | **Low** | Guest Mount 401 Calls & 1.5s UI Polling (`extract-panel.tsx:125-146`) | Mounts fire `GET /api/jobs` & `GET /api/templates?seed=1` even when unauthenticated; active jobs poll every 1.5s without exponential backoff. | Wasted server invocations and console noise on every guest page view. |

---

## Recommendations Summary
- **Zero-infra quick wins:** Replace `ensurePlansSeeded` per-request seeding with in-memory TTL cache / startup seed; switch `usageByTemplate` to `db.usageLedger.groupBy`; add composite DB indexes; adopt `psycopg_pool.ConnectionPool` + `numpy` deskew + `asyncio.Semaphore` worker concurrency; increase `Prefer: wait` poll interval / use Postgres `LISTEN/NOTIFY` when co-located.
- **Scale tier (1k+ jobs/day):** Offload uploads to R2/S3 presigned streams, move webhook delivery + retries to an async outbox queue, and migrate rate-limiting to Redis.
