# 19 — Prioritized Product Improvement Recommendations

> **Classification:**
> - **P0:** Critical security, data integrity, billing bypass, or deployment-breaking issues.
> - **P1:** Important functionality, reliability, accuracy, and major UX/usability fixes.
> - **P2:** Architecture, performance, maintainability, observability, and core SaaS capabilities.
> - **P3:** World-class enterprise intelligence, automation, and strategic differentiators.

---

## P0 — Critical Security, Data Integrity & Runtime Blockers

### 1. Fix Cross-Tenant IDOR on `/api/jobs/[id]*` (P0 — DONE in Phase A)
- **Implemented:** Created `apps/web/src/backend/job-access.ts` (`requireAuthorizedJob`) and UUID-validated `getGuestSessionFromCookie()` (`quota.ts`). Verified in `apps/web/tests/step1-idor.test.ts`.

### 2. Fail-Closed Razorpay Webhook & Production Checkout Guard (P0 — DONE in Phase A)
- **Implemented:** Hardened `billing.ts`, `razorpay/webhook/route.ts`, `checkout/route.ts`, and `confirm/route.ts` (fail-closed `503`, raw HMAC, amount/currency/order verification, atomic `$transaction` replay guard). Verified in `apps/web/tests/step2-razorpay.test.ts`.

### 3. Implement Shared Object Storage (S3/R2) (P0 — DONE in Phase 2 WS1)
- **Implemented:** Created `StorageProvider` abstraction (`LocalStorageProvider`, `S3StorageProvider` for R2/S3) in `apps/web/src/backend/storage/` and `apps/worker/app/storage.py`, scoped private object keys (`uploads/org_*` & `uploads/guest_*`), short-lived presigned download URLs (`30..300s`), private `/file` streaming endpoints (`401`/`404`/`410`), production fail-closed guard, streaming hash upload, and idempotent migration (`scripts/migrate_storage_to_s3.mjs`). Verified in `phase2-storage.test.ts` & `test_storage.py` against local & mock S3 HTTP server; live R2/S3 credentials required at deploy time.

### 4. Authenticate Worker HTTP Surface & Harden Internal Secrets (P0 — DONE in Phase A)
- **Implemented:** Dedicated `INTERNAL_JOB_EVENT_SECRET` (`internal-auth.ts`, `apps/worker/app/security.py`), timing-safe `X-Internal-Secret` on web & worker `/jobs/{job_id}/process`, `?secret=` rejected (`400`), `NEXTAUTH_SECRET` fallback removed, `upload_dir` removed from `/health`. Verified in `step3-internal-auth.test.ts` & `apps/worker/tests/test_security.py`.

---

## P1 — Functionality, Reliability, Billing Accuracy & Core UX

### 5. Enforce SSRF Protections & Add Scope/RBAC Checks (P1 — DONE in Phase A)
- **Implemented:** `apps/web/src/backend/ssrf.ts` (`validateWebhookUrl`, `deliverSafeWebhook`) with connect-time DNS pinning & redirect blocking, webhook scopes (`webhooks:read`/`write`), `OrganizationMember.role` RBAC, and `isPublished` enforcement on `POST /api/v1/extractions`. Verified in `step4-ssrf.test.ts` & `step5-rbac-scopes.test.ts`.

### 6. Fix Atomic Billing, Quota Accuracy & PlanLimit Enforcement (P1 — DONE in Phase 3)
- **Implemented:** CreditLot + QuotaReservation lifecycle; PlanLimit + explicit `captureSource`. See `PHASE3_FINANCIAL_DESIGN.md`.

### 7. Wire Actual `doc_type` Classification & Upgrade OCR / T2 Escalation (P1 — MOSTLY DONE in Phase 4)
- **Implemented:** `classify.py`, `ocr_provider.py`, `ParsedDocument`, `line_items.py`, dual-path Gemini, anti-hallucination.
- **Remaining (Phase 5):** OpenAI adapter; optional PaddleOCR after labelled-scan benchmark; vision T2 (still AI-locked to Stage 3 only).

### 8. Fix DocumentMemory Rule Merge & Failure Circuit Breaker (P1 — DONE in Phase 4)
- **Implemented:** Template-over-memory hierarchy, `merge_rules`, `failCount` + quarantine, Indian validators + evidence confidence.

### 9. Fix Core Frontend UX Bugs & Split Business Desk Navigation (P1)
- **Problem:** `TemplatesPanel` field input loses focus on every character (`key={`${f.name}-${idx}`}`); Studio tool cards don't select corresponding schemas/hints; `ExtractPanel` goes stale on login/logout; Business Desk stacks 6 long panels; Usage renders raw JSON; `hookUrl` pre-fills fake URL; no `retentionDays` selector.
- **Proposed Solution:** Use stable field IDs in `TemplatesPanel`; map Studio tool cards (`gst`, `kyc`, `po`, etc.) to document hints + auto-matching templates; key `ExtractPanel` by `session?.user?.id ?? 'guest'` and skip `/api/jobs` + `/api/templates` fetches for guests; reorganize Business Desk into sub-tabs (`Schemas`, `Keys & Webhooks`, `Billing`, `Usage & Analytics`, `API Quickstart`); add readable usage table, sample-file test inside Schemas, template clone-as-v2-draft, inline extracted value editor before export, and retention selector (`7/30/90` days).
- **Complexity:** Medium (M) · **Dependencies:** Optional `/api/org/settings` endpoint for retention · **Risks:** Keep `site/` copy aligned.

### 10. Harden File Exports & Upgrade Next.js + `xlsx` (P1 — DONE in Phase 2; Gemini dual-path DONE in Phase 4)
- **Implemented:** Next/export hardening (Phase 2); worker prefers `google-genai` with legacy fallback (Phase 4).

---

## P2 — Architecture, Performance, Scalability, Testing & Observability

### 11. Database Integrity: Prisma Migrations & Safe Indexes (P2 — Baseline Done in Phase 2 WS4; FKs/Uniqueness Deferred to Phase 3)
- **Implemented:** Created `prisma/migrations/20261202000000_init_baseline` and `20261202000001_reliability_indexes` (7 non-destructive `CREATE INDEX IF NOT EXISTS` statements), plus duplicate audit (`db-audit.ts`, `scripts/db_audit_duplicates.mjs`).
- **Remaining (Phase 3):** Run `prisma migrate deploy` on managed Postgres, add `@unique` on `UsageLedger.jobId` alongside transactional billing idempotency, address `ApiKey.keyPrefix` collision retry before DB uniqueness, wrap `signup` in `db.$transaction`, and add `@relation` FKs on `UsageLedger`/`DocumentMemory`.

### 12. Worker Performance: Connection Pool, Concurrent Workers & Vectorized Deskew (P2)
- **Problem:** Serial poll loop, unpooled `psycopg.connect`, and pure-Python pixel loops in `_estimate_skew_degrees()`.
- **Proposed Solution:** Use `psycopg_pool.ConnectionPool`, `asyncio.Semaphore` bounded concurrent task execution in `_poll_loop`, and `numpy` vectorized projection variance in `image_preprocess.py`. Cache `PlanLimit` in Next.js memory (5m TTL) and replace `usageByTemplate` JS aggregation with `db.usageLedger.groupBy`.
- **Complexity:** Medium (M) · **Dependencies:** `psycopg-pool`, `numpy` · **Risks:** Monitor DB pool size against Neon/Postgres connection limits.

### 13. Reliable Webhook Delivery Queue, Retries & Delivery Logs (P2)
- **Problem:** Webhooks deliver once synchronously inside `/api/internal/job-events` with no retries or history.
- **Proposed Solution:** Create `WebhookDelivery` outbox table; retry failed deliveries (`3–5` attempts with exponential backoff) via background worker or cron sweep; expose delivery logs in Settings UI.
- **Complexity:** Medium (M) · **Dependencies:** DB migration · **Risks:** Low.

### 14. Automated Test Suite & CI/CD Pipeline + Dockerfiles (P2)
- **Problem:** Zero unit/integration/E2E tests, no CI workflow for `apps/web` or `apps/worker`, no Dockerfiles, and `golden_metrics.py` doesn't exercise the real worker pipeline.
- **Proposed Solution:** Add `vitest` (backend services, authz, exports, quotas), `pytest` (worker `pipeline.py`, `detect_fields.py`, `rules_engine.py`, `chain.py` with mocked Gemini), GitHub Actions CI (`tsc`, `eslint`, `vitest`, `pytest`, `golden_metrics`), and production multi-stage Dockerfiles.
- **Complexity:** Medium-High (M-L) · **Dependencies:** None · **Risks:** None (pure additive quality boost).

### 15. Structured Observability & Request Tracing (P2 — Logging & Correlation IDs DONE in Phase 2 WS5; Audit UI Open)
- **Implemented:** Added `apps/web/src/backend/logger.ts` (secret/KYC/token redaction + JSON logging), `apps/web/src/backend/http.ts` (`X-Request-Id` correlation propagation + `handleRouteError` blocking raw `5xx` error/path/DB leakage), `apps/worker/app/logging_utils.py`, and minimal sanitized `/api/health` & worker `/health`. Verified in `phase2-errors-logging.test.ts` & `test_logging_health.py`.
- **Remaining:** Complete `AuditLog` UI tab and audit events for failed logins / key revocation in Phase 3.

---

## P3 — World-Class Enterprise Capabilities & Product Benchmarking

*(Inspired by best-in-class enterprise SaaS patterns from Linear, Notion, HubSpot, Salesforce, and modern AI document platforms — adapted strictly where they improve extraction speed, trust, and B2B retention.)*

### 16. Split-Screen Visual Bounding-Box Verification & Inline Editing ("Human-in-the-Loop", P3)
- **Problem:** Users currently inspect raw markdown `<pre>` text rather than seeing the original document alongside extracted fields with clickable highlights.
- **Proposed Solution:** Temporarily serve preview page thumbnails (`parsed/{jobId}` TTL) with bounding-box overlays from PyMuPDF/OCR words next to an editable key-value & line-item table so users verify low-confidence fields (`<70%`) in 1 click before export or ERP push.
- **Benefits:** Massive UX trust leap (mirrors modern IDP tools + Linear keyboard-first speed: `Tab`/`Enter` confirm next low-confidence field).
- **Complexity:** High (L).

### 17. Indian Tax & KYC Semantic Validation Engine (`Job.validationJson`, P3)
- **Problem:** `Job.validationJson` is unused (`jobs-public.ts:42` returns fake `{ ok: true }`).
- **Proposed Solution:** Populate `validationJson` with deterministic domain checks: 15-char GSTIN checksum + state code lookup, `CGST + SGST == IGST == 0` cross-checks, `taxable_amount + taxes == total_amount` arithmetic reconciliation, PAN regex `[A-Z]{5}[0-9]{4}[A-Z]`, Aadhaar Verhoeff checksum + auto-masking option (`XXXX-XXXX-1234` for compliance!).
- **Complexity:** Medium (M).

### 18. Command Palette (`Cmd+K`), Batch ZIP/Multi-File Upload & Smart Search (P3)
- **Problem:** Single-file uploads and unsearchable 30-item Document Shelf slow down accounting teams processing 50+ invoices/month.
- **Proposed Solution:** Multi-file batch dropzone + bulk Excel export (1 row per invoice in one consolidated sheet!), full-text/filter search on Document Shelf (by vendor, GSTIN, date range, status), and Linear-style `Cmd+K` quick jump.
- **Complexity:** Medium (M).

### 19. Team Invitations, Multi-Org Switching & Per-Template Model Routing (P3)
- **Problem:** Schema has `OrganizationMember.role`, `Template.primaryModel`, and `Template.fallbackModelsJson`, none exposed or wired.
- **Proposed Solution:** Org member invites + switcher in header; honor `Template.primaryModel` & `fallbackModelsJson` inside worker `build_chain()`.
- **Complexity:** Medium (M).

### 20. Enterprise Connectors & Natural-Language Schema Assistant (P3)
- **Problem:** B2B users must manually export CSV/XLSX or code against webhooks.
- **Proposed Solution:** One-click connectors for Tally XML/JSON, Zoho Books, Google Sheets; plus an AI "Describe your document" wizard in `TemplatesPanel` that infers typed fields + starter regex rules from a sample upload in 10 seconds (respecting Stage 3/design-time boundaries).
- **Complexity:** High (L).
