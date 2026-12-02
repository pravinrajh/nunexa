# 23 — Changelog

> Tracks historical implementation milestones (from `git log`) and knowledge-base documentation updates.

---

## [2026-12-02] Editorial AI Workbench UI upgrade (R0–R1)
- **Tokens:** Contrast-safe `--nx-*` CSS variables + Tailwind hex palette (`ink` / `gold` / `pine` / `border` scales); shared `.nx-btn*`, `.nx-input`, `.nx-kicker`.
- **Primitives:** `ConfirmDialog` + `useConfirm` (focus trap / Escape); `StageTimeline`; `KpiStat`.
- **Shell:** Single mobile Menu; AuthDialog focus trap; skip link (prior pass).
- **Studio:** Compact doc-type chips; dropzone-first empty state; split preview/fields workbench ≥lg; sticky save bar on edits.
- **Shelf:** Table/cards toggle (table default); Business Overview KPIs.
- **Destructive confirms:** Template delete, API key revoke, webhook delete, subscription cancel — no `window.confirm`.
- **Docs:** Blueprint status updated to R0–R1 shipped.

## [2026-12-02] UI/UX Audit & Redesign Blueprint (docs only)
- **Audit:** [`audits/ui-ux-audit.md`](./audits/ui-ux-audit.md) — full product surface map, visual/IA/UX/a11y/responsive findings with code + guest browser evidence (1440 / 768 / 390).
- **Blueprint:** [`audits/ui-ux-redesign-blueprint.md`](./audits/ui-ux-redesign-blueprint.md) — recommended **Editorial AI Workbench** direction, tokens, components, Studio/Business/Shelf/Schema concepts, phased R0–R7 roadmap.
- **No application source changes** in the original documentation pass (implementation followed separately).

## [2026-12-02] Phase 6 — Platform Intelligence, Scale & Ecosystem
- **Audit:** [`PHASE6_PLATFORM_AUDIT.md`](./PHASE6_PLATFORM_AUDIT.md); report [`PHASE6_COMPLETION_REPORT.md`](./PHASE6_COMPLETION_REPORT.md).
- **Multi-tenant:** `viewer` role, invites, org switch cookie, centralized `rbac.ts`.
- **Events/Webhooks:** `PlatformEvent` + `WebhookDelivery` outbox, retries, auto-disable, delivery history/retry APIs.
- **Workflows:** Built-in invoice/PO/receipt/general definitions; runs sync from jobs without re-extract.
- **API:** Cursor pagination, `/v1/templates/{id}`, workflows, metrics, org settings/members.
- **AI cost:** Estimated paise metrics (not invoices); `/api/v1/metrics`.
- **Retention:** Org `retentionDays` settings; `POST /api/jobs/{id}/forget`.
- **Ops/CI:** Ops overview; `.github/workflows/ci.yml`; migration `20261202000003_phase6_platform_scale`.
- **Tests:** Web **83/83** (`npm test`). Load soak / DR restore drill: not run.
- **Docs:** `PHASE6_*.md` suite + updates to API/roles/deployment.

## [2026-12-02] Phase 5 — Product Experience, B2B/B2C Workflows & UX
- **Audit:** [`PHASE_5_PRODUCT_EXPERIENCE_AUDIT.md`](./PHASE_5_PRODUCT_EXPERIENCE_AUDIT.md).
- **IA:** Business Desk tabs + hash deep-links (`#studio`, `#documents`, `#business/…`); org context in header.
- **B2C:** Fixed ISS-14/15; tool→template mapping; cancel; inline corrections API (original snapshot preserved); history search/filter; onboarding tips.
- **B2B:** Schema designer (instructions, descriptions, JSON preview, clone); Document Memory read-only UI; credit lots + usage table; API docs tab; empty webhook URL.
- **A11y:** AuthDialog `role="dialog"` / Escape / initial focus; `aria-current` nav; focus-visible rings; reduced-motion.
- **APIs (no migration):** `POST /api/jobs/[id]/corrections`, `GET /api/document-memory`.
- **Tests:** Web **72/72**, Worker **37/37**, tsc/lint/golden/smoke PASS. Browser E2E not present.
- **Docs:** [`PHASE_5_PRODUCT_EXPERIENCE.md`](./PHASE_5_PRODUCT_EXPERIENCE.md).

## [2026-12-02] Phase 4 — AI Extraction Intelligence, Accuracy & Reliability
- **Classification:** `classify.py` multi-signal `doc_type` / `doc_family` wired into `pipeline.py` (replaces hardcoded `unknown`).
- **OCR:** Modular `ocr_provider.py` (Tesseract default; optional Paddle behind env); selective preprocess retained.
- **Layout:** `document_model.py` (`ParsedDocument`, blocks, bboxes) + `line_items.py` table heuristics.
- **Field detect:** Expanded synonyms/types in `detect_fields.py`.
- **Stage 3:** Dual-path Gemini (`google-genai` + legacy), `prompts.py` anti-hallucination, hallucinated-key drop, bounded retries.
- **Document Memory:** Template-over-memory hierarchy, safe merge, `failCount` / quarantine (`MEMORY_FAIL_QUARANTINE`).
- **Validation & confidence:** `validation.py` (GSTIN/PAN/dates/tax math — format only) + evidence-aware `confidence.py` (not calibrated).
- **Review readiness:** `_validation` / `_field_evidence` / `_line_items` nested under `confidenceJson`.
- **Benchmarks:** `golden_metrics.py` uses production `guess_doc_family` + line-item F1; GST header F1 `1.000`, doc-type `1.000`, line-item F1 `1.000` on **3 synthetic fixtures** (limitation documented).
- **Tests:** Web `66/66`; Worker `37/37` (+ Phase 4 suites); `tsc`, lint, `smoke_p3_rules.py`, `golden_metrics.py` pass.
- **Design / ADR:** [`PHASE4_EXTRACTION_DESIGN.md`](./PHASE4_EXTRACTION_DESIGN.md), ADR-018, [`10_AI_EXTRACTION_PIPELINE.md`](./10_AI_EXTRACTION_PIPELINE.md), [`11_DOCUMENT_MEMORY_AND_RULES.md`](./11_DOCUMENT_MEMORY_AND_RULES.md).

## [2026-12-02] Phase 3 — Billing, Quota Management & Financial Integrity (Workstreams 1–9)
- **WS1–WS2 (Atomic Quota & Billing Lifecycle):** Implemented `CreditLot` + `QuotaReservation` with row-locked conditional updates, reserve→commit/release/refund state machine, pre-committed entitlement expiry (so failed quota checks cannot roll back `entitlement_expired` ledger rows), worker payload page-count adjustment (`extraction.parsed`), job cancel route, and stuck-job reservation release in `ops.ts`.
- **WS3 (Credit Lots & Subscriptions):** Separated recurring monthly allocations from stackable non-expiring prepaid page packs; FEFO→FIFO consumption; renew / cancel / past_due / upgrade-downgrade without orphaning prior balances; idempotent legacy Subscription→CreditLot sync + backfill CLI (`scripts/backfill_phase3_billing.mjs`).
- **WS4 (Razorpay Integrity):** Preserved Phase A HMAC/amount/currency/order/replay protections; added durable `PaymentEvent` webhook inbox, order amount/currency snapshots, out-of-order `payment.failed` / `order.paid` safety, and safe webhook retry after failed fulfillment.
- **WS5 (UsageLedger):** Integer-paise COGS, unique `idempotencyKey`, guest vs org attribution (`organizationId` nullable + `guestSessionId`), compensating entries for refunds/corrections, PostgreSQL immutability trigger + FakeDb enforcement.
- **WS6–WS7 (Plan Limits & Guest):** Enforced `maxFileBytes` / `maxPagesPerJob` before storage & OCR; explicit `captureSource` (never filename inference); unified free lifetime across Studio + `/api/v1/extractions`; atomic guest trial; signup conversion without duplicating ledger or consuming free jobs.
- **WS8–WS9 (Billing UI & Reconciliation):** Authoritative `/api/billing/status` balances (monthly vs pack vs free); read-only `runFinancialReconciliation` + explicit audited repair; CLIs `scripts/reconcile_billing.mjs`, `scripts/db_audit_duplicates.mjs`, `scripts/verify_pg_concurrency.mjs` (`npm run test:pg`).
- **Schema:** `prisma/migrations/20261202000002_phase3_financial_integrity` (non-destructive; pre-flight duplicate halt; CreditLot backfill `ON CONFLICT DO NOTHING`).
- **Tests:** `66/66` TS (`npm test`), `14/14` Python worker tests, `tsc --noEmit`, `npm run lint`, `smoke_p3_rules.py`, `golden_metrics.py`. Live PostgreSQL concurrency: **not executed** on this host (`POSTGRES_UNAVAILABLE`, exit 2) — script ready for `TEST_DATABASE_URL`.
- **Design:** [`PHASE3_FINANCIAL_DESIGN.md`](./PHASE3_FINANCIAL_DESIGN.md).

## [2026-12-02] Phase 2 — Production Infrastructure & Reliability (Workstreams 1–6)
- **WS1 (Shared Cloud Object Storage):** Implemented `StorageProvider` (`LocalStorageProvider`, `S3StorageProvider` for R2/S3 via `@aws-sdk/client-s3` + `s3-request-presigner` on web and `boto3` + pure-stdlib SigV4 fallback on Python worker), private scoped object keys (`uploads/org_*` & `uploads/guest_*`), authorized download/presigned-URL endpoints (`GET /api/jobs/[id]/file`, `GET /api/v1/extractions/[id]/file`), production fail-closed guard, legacy local fallback, retention original cleanup in `ops.ts`, and idempotent verified migration CLI (`scripts/migrate_storage_to_s3.mjs`).
- **WS2 (Distributed Rate Limiting):** Implemented `RateLimitProvider` (`UpstashRedisRateLimitProvider`, `TcpRedisRateLimitProvider` via `ioredis` Lua, `MemoryRateLimitProvider`), trusted proxy IP trust (`TRUSTED_PROXY_MODE` blocking `X-Forwarded-For` spoofing), HMAC-hashed rate-limit keys, explicit endpoint fail-closed/fail-open policies, and production fail-closed startup protecting signup, NextAuth login, guest uploads, job creation/confirm, `/api/v1/*`, billing, and webhooks.
- **WS3 (Dependency Security & Export Reliability):** Upgraded `next` & `eslint-config-next` (`15.1.0 -> 15.5.29`, 0 critical CVEs), uninstalled vulnerable `xlsx@0.18.5`, added `exceljs@^4.4.0` multi-sheet XLSX export and `docx@^9.16.2` genuine OpenXML `.docx` export (`export.ts`, `?format=doc` upgraded to `.docx`), neutralized CSV/XLSX formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`), and hardened `Content-Disposition` filename sanitization.
- **WS4 (Database Migration Foundation):** Added `prisma/migrations/migration_lock.toml`, `20261202000000_init_baseline`, and `20261202000001_reliability_indexes` (7 non-destructive `CREATE INDEX IF NOT EXISTS` indexes on `Job` and `Subscription`), root `db:migrate:deploy`/`db:migrate:status` scripts, and duplicate audit tooling (`backend/db-audit.ts`, `scripts/db_audit_duplicates.mjs`).
- **WS5 (Production-Safe Error Handling & Logging):** Added `apps/web/src/backend/logger.ts`, `apps/web/src/backend/http.ts`, and `apps/worker/app/logging_utils.py`, adding `X-Request-Id` propagation, secret/KYC/token log scrubbing, safe `5xx` responses across all sensitive routes, and minimal `/api/health` + worker `/health`.
- **WS6 (Guest Pool Isolation):** Stopped creating/attaching `"Guest Pool"` `Organization` rows on new guest uploads (`organizationId: null`), guarded `job-access.ts` and `GET /api/jobs` / `/api/v1/extractions` against legacy guest-job exposure, isolated `internal/job-events` from polluting `UsageLedger`/org webhooks on guest events, and disabled `DocumentMemory` sharing in worker `extract.py` when `organization_id is None`.
- **Verification & KB Updates:** Updated `.env.example`, ADRs `012–016`, deployment/testing/security KB docs; verified `51/51` TS tests, `11/11` Python tests, `tsc --noEmit`, `npm run lint`, `npm run build` (`15.5.29`), `smoke_p3_rules.py`, and `golden_metrics.py` (with missing local Postgres/Redis/R2 infrastructure explicitly documented).

## [2026-12-02] Phase A Security Stabilisation (Steps 1–6)
- **Step 1 (IDOR & Guest Isolation):** Added `apps/web/src/backend/job-access.ts` (`requireAuthorizedJob`) and UUID-validated `getGuestSessionFromCookie()` (`quota.ts`), eliminating unauthenticated cross-tenant IDOR on `GET /api/jobs/[id]`, `POST /api/jobs/[id]/confirm`, and `GET /api/jobs/[id]/export`, plus filename sanitization and guest `template_id` blocks.
- **Step 2 (Razorpay Payment Security):** Hardened `billing.ts`, `/api/billing/checkout`, `/api/billing/confirm`, `/api/billing/status`, and `/api/billing/razorpay/webhook` to fail closed (`503`) when secrets/keys are missing in production or on webhooks, verify raw-body HMAC-SHA256 + amount/currency/order matching, and prevent replay/duplicate activation via atomic `db.$transaction` (`pending -> active` + `razorpayPaymentId` uniqueness).
- **Step 3 (Worker & Internal Auth):** Added `apps/web/src/backend/internal-auth.ts` and `apps/worker/app/security.py`, enforcing dedicated `INTERNAL_JOB_EVENT_SECRET` with SHA-256 constant-time matching across web internal endpoints (`/api/internal/*`) and worker (`POST /jobs/{job_id}/process`), removing `NEXTAUTH_SECRET` fallback and `?secret=` query parameter auth, and stripping `upload_dir` from worker `/health`.
- **Step 4 (SSRF Protection):** Added `apps/web/src/backend/ssrf.ts` (`validateWebhookUrl`, `deliverSafeWebhook`) blocking localhost/private/metadata/tunneled IPv4+IPv6 ranges, DNS rebinding at TCP connect time, and 3xx redirects; wired into `/api/v1/webhooks`, `/api/v1/extractions`, and `webhooks.ts`.
- **Step 5 (RBAC, Scopes & Template Publication):** Updated `api-auth.ts`, `api-keys.ts`, `/api/v1/*`, `/api/templates*`, and `/api/billing/checkout|confirm` to use timing-safe API key verification, enforce `webhooks:read`/`webhooks:write` scopes, enforce `OrganizationMember.role === 'admin'` on admin routes, and block unpublished draft templates (`409 TEMPLATE_NOT_PUBLISHED`) on `POST /api/v1/extractions`.
- **Step 6 (Security Regression Suite):** Established dependency-free TS (`apps/web/npm test`: 27/27 passing) and Python (`apps/worker/tests/test_security.py`: 5/5 passing) security regression tests; updated Knowledge Base and ADR-008–011.

## [2026-12-02] Knowledge Base Creation & Comprehensive Audit
- Created `PROJECT_KNOWLEDGE_BASE/` (34 structured documents across core reference, `diagrams/`, and `audits/`) and `AI_WORKING_GUIDELINES.md`.
- Completed line-by-line discovery and audit of `apps/web`, `apps/worker`, `prisma/schema.prisma`, `site/`, `scripts/`, `fixtures/`, and `product-spec/`.
- Verified pure-Python `golden_metrics.py` (`exit=0`), `smoke_p3_rules.py` (`exit=0`), and `ast.parse` across all Python source files; documented missing local `node_modules`/`.venv` preventing `tsc`/`eslint` execution.
- Identified P0 vulnerabilities (IDOR on `/api/jobs/[id]*`, Razorpay webhook verification bypass, unauthenticated worker endpoint, Netlify/local-disk mismatch) and P1–P3 roadmap.

---

## Historical Repository Commits (`main`)

| Commit | Summary | Phase |
|---|---|---|
| `3a84638` | Publish the studio, document shelf, and business desk, including the same pages on GitHub Pages (`site/` + `apps/web` editorial UI redesign). | UI Refresh |
| `d7923c7` | Implement P6 India harden: golden metrics (`golden_metrics.py`), ops crons (`ops.ts`, `/api/internal/ops`), camera preprocess/handwriting cap (`image_preprocess.py`), magic-byte file sniff (`file-sniff.ts`), and `smoke_p6_ops.py`. | P6 |
| `f3d8c57` | Implement P5 billing: `Plan`/`PlanLimit`/`Subscription` seeding, Razorpay checkout + test mode, webhook, billable page multiplier, `UsageLedger.costInrEstimate`, and `smoke_p5_billing.py`. | P5 |
| `1806962` | Implement P4 public API, webhooks, and usage ledger: `/api/v1/*`, API key hashing, 60/min rate limit, HMAC webhooks, `notify.py` -> `/api/internal/job-events`, `docs/API.md`, `smoke_p4_api.py`. | P4 |
| `2452a89` | Implement P3 templates, Document Memory, and rules-before-LLM (`templates.ts`, `fingerprint.py`, `memory.py`, `rules_engine.py`, `smoke_p3_rules.py`). | P3 |
| `447f565` | Implement P2 B2C MVP: heuristic field detect (`detect_fields.py`), confirm-fields flow, Stage 3 chain (`gemini_flash_lite.py` + `heuristic.py`), JSON/CSV/XLSX/DOC export, guest 1 + auth 7 quota, original delete. | P2 |
| `a928281` | Implement P1 classify + Pass-A parse: `POST /api/jobs`, worker DB polling (`FOR UPDATE SKIP LOCKED`), PyMuPDF/Tesseract `pipeline.py`, preview UI. | P1 |
| `311a188` | Deploy static Nunexa landing on GitHub Pages (`.github/workflows/pages.yml`, initial `site/`). | Pages |
| `bca972c` | Freeze Stage 3 AI (`product-spec/brd/AI-EXTRACTION-LOCKED.md`, `.env.example` keys). | Spec |
| `87ab4c2` | Clarify deploy docs (single Netlify site + Neon DB note). | Docs |
| `17b67c4` | Restructure for single Netlify deploy (`apps/web` frontend + backend). | P0 |
| `3825610` | Initial Nunexa P0: Next.js auth, Prisma schema, worker `/health` stub, Docker Compose, Netlify config. | P0 |
