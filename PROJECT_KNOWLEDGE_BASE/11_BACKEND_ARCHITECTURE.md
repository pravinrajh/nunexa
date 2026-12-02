# 11 — Backend Architecture (`apps/web/src/backend` & `apps/worker`)

> **Confidence:** High — Complete module-by-module trace of TypeScript backend helpers and Python worker runtime.

---

## 1. Next.js Server-Side Modules (`apps/web/src/backend/`)

| Module | Exports & Responsibilities | Critical Dependencies / Side Effects |
|---|---|---|
| `db.ts` | `db` (`PrismaClient` global singleton) | Shared Postgres connection pool; no explicit disconnect or Neon serverless adapter |
| `auth.ts` | `authOptions` (Credentials + JWT) | Queries `User` (`bcrypt.compare`) on authorize; queries `OrganizationMember` + `Organization` on **every `session()` callback** |
| `session.ts` | `requireSession()` | Wraps `getServerSession(authOptions)`; requires `id` + `organizationId` |
| `api-auth.ts` | `requireApiAuth(req, needed?)`, `jsonError()` | Checks Bearer key first (SHA-256 hash check, `60/min` rate limit, async `lastUsedAt` update, comma-split scopes), else falls back to `requireSession()` with `SESSION_SCOPES` |
| `api-keys.ts` | `generateApiKeyMaterial()`, `createApiKey()`, `serializeApiKey()`, `hashApiSecret()`, `parseApiKeyHeader()` | Key format `nx_live_<8hex>_<base64url>`; raw secret never stored |
| `storage.ts` | `resolveUploadRoot()`, `assertAllowedFile()`, `saveUpload()` | Hardcodes `MAX_BYTES = 10MB`; resolves `LOCAL_UPLOAD_DIR` relative to `apps/web` (`../../`); writes files synchronously to disk |
| `file-sniff.ts` | `sniffFileKind()`, `assertSniffedUpload()` | Inspects magic bytes (`%PDF-`, PNG, JPEG, RIFF..WEBP, TIFF II/MM); rejects disguised executables/HTML/SVG |
| `quota.ts` | `getOrgQuotaSnapshot()`, `assertAuthQuota()`, `bumpAuthQuota()`, `assertApiQuota()`, `assertGuestQuota()`, `bumpGuestQuota()` | Reads `PlanLimit` (via `ensurePlansSeeded()`); manages `nunexa_guest` cookie (`maxAge: 1yr`); increments `User.freeJobsUsed` / `GuestSession.usedJobs` |
| `plans.ts` | `PLAN_DEFS`, `ensurePlansSeeded()`, `getPlanByCode()`, `listPaidPlans()` | Idempotently seeds `guest`, `free`, `starter`, `pro`, `b2b` rows on demand |
| `billing.ts` | `razorpayConfigured()`, `estimateCostInr()`, `getActiveSubscription()`, `createCheckoutOrder()`, `activateSubscription()`, `consumePages()`, `verifyRazorpayWebhookSignature()` | Calls Razorpay Orders REST API or generates `order_test_*`; HMAC-SHA256 verification; decrements `pagesRemainingMonth` |
| `rate-limit.ts` | `checkRateLimit(identity)` | In-memory `Map<string, { timestamps: number[] }>` (60 timestamps per 60s; never prunes stale keys) |
| `templates.ts` | `INVOICE_FIELDS`, `KYC_FIELDS`, `INVOICE_STARTER_RULES`, `KYC_STARTER_RULES`, `serializeTemplate()` | Static Indian GST & KYC starter schemas + regexes |
| `jobs-public.ts` | `serializeExtraction(job)` | Normalizes DB `Job` JSON string columns into public API shape |
| `export.ts` | `toCsv()`, `toJson()` | Strips `_confidence` key and serializes extracted fields (`XLSX` and `.doc` HTML live inline in route handlers!) |
| `webhooks.ts` | `generateWebhookSecret()`, `signWebhookPayload()`, `deliverJobWebhooks()`, `serializeWebhook()` | HMAC-SHA256 `{timestamp}.{raw_body}`, 10s `AbortSignal.timeout`, single attempt, updates `lastTriggeredAt`/`lastResponseCode` |
| `usage.ts` | `recordUsage()`, `usageByTemplate()` | Inserts `UsageLedger` + calls `consumePages()`; aggregates up to `5000` rows in JS memory (`take: 5000`) |
| `ops.ts` | `sweepStuckJobs()`, `purgeExpiredExtractions()`, `setJobRetention()` | Raw SQL query using Postgres `NOW()` for stuck jobs (`STUCK_JOB_MINUTES`, default 30m); loops updates + `AuditLog` writes |

---

## 2. Python Worker Modules (`apps/worker/app/`)

| Module | Key Functions / Classes | Execution Flow & Internals |
|---|---|---|
| `main.py` | `lifespan`, `_poll_loop`, `process_job`, `_process_parse`, `_process_extract` | Loads `.env` & `apps/web/.env`; runs background 2s poll loop + FastAPI routes; orchestrates parse -> detect -> extract -> file deletion -> `notify_job_event` |
| `db.py` | `database_url`, `connect`, `fetch_job`, `claim_next_queued`, `claim_next_extract`, `claim_job`, `update_job` | Opens a new `psycopg.connect(...)` per query (no connection pool!); atomic claiming via `FOR UPDATE SKIP LOCKED` |
| `pipeline.py` | `classify_and_parse`, `process_job_record`, `_ocr_image_bytes` | Dispatches image vs PDF (`fitz`); invokes `image_preprocess`; runs `pytesseract`; computes `billable_pages` |
| `image_preprocess.py` | `preprocess_image_bytes`, `_estimate_skew_degrees`, `detect_handwriting_hint` | Pillow EXIF + autocontrast + 1.15x contrast + row-variance skew angle estimation |
| `detect_fields.py` | `LABEL_PATTERNS`, `detect_fields`, `_sample_near` | Regex label matcher returning `{ name, type, required, description, sample, confidence }` |
| `fingerprint.py` | `compute_fingerprint` | Extracts up to 24 label keys -> `sha256[:32]` |
| `rules_engine.py` | `apply_rules`, `generate_rules_from_extraction`, `_transform` | Regex engine + automatic post-LLM rule synthesis (`remove_commas`, `trim`) |
| `memory.py` | `lookup_memory`, `upsert_memory` | Raw SQL against `"DocumentMemory"` |
| `extract.py` | `run_extraction` | Checks T3 rules -> invokes `build_chain().extract()` -> maps custom attempts -> updates memory |
| `extractors/types.py` | `FieldDef`, `ExtractResult`, `FieldExtractor`, `FallbackChain` | Sequential provider fallback protocol |
| `extractors/chain.py` | `build_chain` | Parses `EXTRACTOR_FALLBACK_CHAIN` (`gemini-flash-lite,heuristic`) |
| `extractors/gemini_flash_lite.py` | `GeminiFlashLiteExtractor`, `parse_json_object` | Calls `google.generativeai` `generate_content_async` with `temperature=0.1` and `response_mime_type="application/json"`, strips markdown fences |
| `extractors/heuristic.py` | `HeuristicExtractor`, `_find` | Offline regex extraction fallback for smoke tests / missing keys |
| `notify.py` | `notify_job_event` | `urllib.request.urlopen` POST to `${WEB_URL}/api/internal/job-events` with 15s timeout |

---

## 3. Architectural Observations on Backend Quality

1. **Duplicate Export Route Logic:** `apps/web/src/app/api/jobs/[id]/export/route.ts` and `apps/web/src/app/api/v1/extractions/[id]/export/route.ts` duplicate identical XLSX and HTML-DOC formatting code verbatim instead of placing it in `src/backend/export.ts`.
2. **Duplicate Confirm Logic:** `api/jobs/[id]/confirm/route.ts` and `api/v1/extractions/[id]/confirm-fields/route.ts` duplicate field-merging and re-queuing logic.
3. **No Worker Connection Pooling:** Every worker DB operation (`db.py:24`, `memory.py:16`, `main.py:46,156`) opens and closes a fresh TCP/Postgres connection (`psycopg.connect`) rather than using `psycopg_pool.ConnectionPool`.
4. **Sync `asyncio.run` inside Threadpool:** `_process_extract` bridges sync `psycopg`/FastAPI worker threads to async `FallbackChain.extract` via `asyncio.run(...)` (`main.py:184`).
5. **No Structured Logging / Correlation IDs:** Next.js relies on sporadic `console.error` (`signup/route.ts:75`) and swallows webhook/worker fetch failures silently (`catch(() => {})`); worker uses basic `logging.basicConfig` with no `request_id` or `job_id` structured JSON log fields.
