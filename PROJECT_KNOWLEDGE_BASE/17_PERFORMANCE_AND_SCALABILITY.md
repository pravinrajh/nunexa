# 17 — Performance & Scalability Analysis

> **Confidence:** High — Derived from static analysis of database queries, concurrency loops, file I/O, image processing, and frontend polling.

---

## 1. Key Bottlenecks & Scalability Risks

*(Detailed issue scoring and metrics in [`audits/performance-audit.md`](./audits/performance-audit.md).)*

1. **Pure-Python Pixel Loop in Image Deskew (`apps/worker/app/image_preprocess.py:56-88`) [HIGH CPU]:**
   - `_estimate_skew_degrees()` runs up to 31 rotations (`-4.0..4.0` step `0.5`, plus `-12..12` if flat) on a `400px`-wide image, executing `list(rotated.getdata())` and Python `sum()` loops row by row per angle!
   - Replacing Python pixel loops with NumPy/OpenCV or vectorizing in `numpy` (1D row projection `img_arr.mean(axis=1).var()`) yields a **20–50× speedup** per image.
2. **Serial Worker Poll Loop (`apps/worker/app/main.py:261-277`) [HIGH LATENCY]:**
   - `_poll_loop` claims 1 job and `await asyncio.to_thread(_process_parse, claimed)` blocks the poll loop until the entire job (OCR + Gemini API!) finishes before claiming the next job! Under multi-user load, queued jobs wait serially unless triggered via HTTP push (`POST /jobs/{id}/process`).
3. **Unpooled `psycopg.connect` Per Query (`apps/worker/app/db.py:24`) [MEDIUM LATENCY / CONNECTION EXHAUSTION]:**
   - Every `fetch_job`, `claim_job`, `update_job`, `lookup_memory`, `upsert_memory`, and `_merge_template_fields` opens and closes a fresh Postgres TCP/TLS connection. Against managed Postgres (e.g., Neon), TLS handshake per step adds 50–150ms per update and risks exhausting connection limits.
4. **Synchronous `fetch` Webhooks & `Prefer: wait` Polling (`webhooks.ts`, `v1/extractions/route.ts:15-24`) [HIGH CONCURRENCY RISK]:**
   - `deliverJobWebhooks` blocks `/api/internal/job-events` for up to `10s * N_webhooks` sequentially in one HTTP request.
   - `Prefer: wait=30` holds a Next.js serverless function open polling DB every 750ms (up to **40 DB queries per request!**), exhausting serverless concurrency and Postgres connections under burst API traffic.
5. **DB Query Overhead on Hot Paths:**
   - `ensurePlansSeeded()` (`plans.ts:61-98`) executes up to 5 sequential `db.plan.findUnique` queries on **every single upload and billing check** instead of caching in memory or seeding once at deploy/startup.
   - `auth.ts:45-50` queries `db.organizationMember.findFirst` with `include: { organization: true }` on **every `getServerSession` call**.
   - `usageByTemplate()` (`usage.ts:57`) pulls up to 5,000 `UsageLedger` rows into Node memory to aggregate in JS instead of Postgres `GROUP BY`.
6. **Whole-File Buffering in Next.js (`jobs/route.ts:94`, `v1/extractions/route.ts:80`):**
   - `Buffer.from(await file.arrayBuffer())` loads entire 10–50MB files into JS heap before writing to disk (`saveUpload`), limiting concurrency on low-memory containers.
7. **Unbounded In-Memory Rate Limiter (`rate-limit.ts:5`):**
   - `buckets = new Map<string, Bucket>()` never deletes expired entries—continuous unique keys leak heap indefinitely, while horizontal scaling resets counts per instance.
8. **Missing Composite Indexes on `Job` (`schema.prisma:134-136`):**
   - Worker queue claim filters `status` + sorts `createdAt`; org job listings filter `organizationId` + `channel` + sort `createdAt`.
9. **Continuous Frontend Polling (`extract-panel.tsx:130-146`):**
   - Polls `GET /api/jobs/[id]` every 1.5s from client without exponential backoff or SSE/WebSocket push, keeping DB/session read load elevated during slow OCR jobs.

---

## 2. Recommended Target Architecture (Only Justified Complexity)

- **Immediate (zero new infra):** Cache `PlanLimit` in-process (TTL 5m), replace JS `usageByTemplate` with `db.usageLedger.groupBy`, use `psycopg_pool.ConnectionPool` in worker, use bounded worker `ThreadPoolExecutor` / `asyncio.Semaphore`, add missing composite DB indexes, vectorize `_estimate_skew_degrees` with `numpy`.
- **Pre-Scale (at >1k jobs/day or multi-instance):** Replace `./.tmp/uploads` with S3/R2 presigned/streaming storage, move rate limiting to Redis (`Upstash` / Redis), and offload webhook delivery & retries to a lightweight job queue (BullMQ / Celery / DB webhook outbox table) rather than blocking HTTP responses.
