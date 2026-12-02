# 20 — Prioritized Product Roadmap

> **Strategy:** Sequence fixes cleanly—secure and stabilize the foundation before scaling or building P3 differentiators. Do not parallelize risky DB/storage changes with feature churn.

---

## Phase A — Security Stabilisation (Steps 1–6 Complete) & Remaining UI Bugs

**Security Scope Complete (2026-12-02):** Steps 1–6 implemented and verified by 27 TS + 5 Python automated security regression tests:

1. **[DONE] Patch `/api/jobs/[id]*` IDOR** (`ISS-01`) — `requireAuthorizedJob()` (`job-access.ts`) enforces `organizationId` OR verified `nunexa_guest` cookie `GuestSession`.
2. **[DONE] Fail-Closed Razorpay Webhook, Prod Guard & Replay Protection** (`ISS-02`, `ISS-09`) — Raw-body HMAC-SHA256 verification required (`503` if unset), test checkout blocked in production, amount/currency/order checks, and atomic `$transaction` replay prevention (`billing.ts`).
3. **[DONE] Lock Down Internal & Worker Endpoints** (`ISS-04`) — Dedicated `INTERNAL_JOB_EVENT_SECRET` (`internal-auth.ts`, `security.py`), timing-safe verification on worker `/jobs/{id}/process` & web `/api/internal/*`, `?secret=` rejected, `NEXTAUTH_SECRET` fallback removed.
4. **[DONE] Harden Webhook SSRF & RBAC / Scopes / Template Publication** (`ISS-05`, `ISS-16`) — Connection-time DNS pinning + redirect blocking (`ssrf.ts`), webhook scopes, `OrganizationMember.role === 'admin'` enforcement, and `isPublished` gate on `/api/v1/extractions`.
5. **[REMAINING IN PHASE A/B] Non-Security UX Bugs & `next@15.1.0` Upgrade** (`ISS-14`, `ISS-15`, `SEC-08`) — Fix `TemplatesPanel` field input focus key, `ExtractPanel` auth sync, and upgrade `next@15.1.0` (CVE-2025-66478).

*Security Exit Gate:* All Phase A Steps 1–6 security controls implemented and verified via `apps/web/npm test` (27/27) and `apps/worker/tests/test_security.py` (5/5).

---

## Phase 2 — Production Infrastructure & Reliability (Completed 2026-12-02)

**Infrastructure Scope Complete (2026-12-02):** All 6 Phase 2 workstreams implemented and verified by 51 TS tests + 11 Python tests + `next build` (`15.5.29`), while live external PostgreSQL/Redis/R2 integration awaits target environment provisioning:

1. **[DONE] Shared Cloud File Storage (WS1)** (`ISS-03`) — Provider abstraction (`LocalStorageProvider`, `S3StorageProvider` for Cloudflare R2/AWS S3) across web & worker, short-lived presigned download URLs (`30..300s`), private authorized `/file` endpoints, fail-closed prod configuration, and idempotent migration (`scripts/migrate_storage_to_s3.mjs`).
2. **[DONE] Distributed Rate Limiting (WS2)** (`SEC-07`, `ISS-19`) — `RateLimitProvider` abstraction (`UpstashRedisRateLimitProvider`, `TcpRedisRateLimitProvider` via `ioredis`, local `MemoryRateLimitProvider`), trusted proxy IP trust (`TRUSTED_PROXY_MODE`), HMAC-hashed keys, fail-closed prod & endpoint failure policies protecting signup, login, guest uploads, job confirm, `/api/v1/*`, billing, and webhooks.
3. **[DONE] Dependency Security & Export Reliability (WS3)** (`SEC-08`, `ISS-18`) — Upgraded `next` (`15.1.0 -> 15.5.29`, 0 critical), removed `xlsx@0.18.5`, implemented `exceljs` XLSX + OpenXML `docx` exports, CSV formula escaping (`=`, `+`, `-`, `@`, `\t`, `\r`), and filename sanitization.
4. **[DONE — Baseline & Indexes] Database Migration Foundation (WS4)** (`ISS-17`) — Created `prisma/migrations/20261202000000_init_baseline` + `20261202000001_reliability_indexes` (7 non-destructive indexes) and duplicate audit tooling (`scripts/db_audit_duplicates.mjs`).
5. **[DONE] Production-Safe Error Handling & Logging (WS5)** (`SEC-09`) — Added `logger.ts`, `http.ts`, and `logging_utils.py` with `X-Request-Id` propagation, secret/KYC scrubbing, safe `5xx` responses across all sensitive routes, and minimal `/api/health` & `/health`.
6. **[DONE — Infra Isolation] Guest Pool Isolation (WS6)** (`ISS-16`) — Eliminated `"Guest Pool"` org creation/attachment for new guest jobs (`organizationId: null`), blocked org access to legacy guest jobs (`job-access.ts`), skipped `UsageLedger`/webhooks on guest events (`internal/job-events`), and skipped `DocumentMemory` when `organization_id is None`.

*Infrastructure Exit Gate:* Code, tests (`51/51` TS, `11/11` Python), and `next build` pass cleanly; live deploy still requires running `prisma migrate deploy` against target PostgreSQL and provisioning R2/S3 + Redis/Upstash credentials.

---

## Phase 3 — Billing, Quota Management & Financial Integrity (Completed 2026-12-02)

**Financial Scope Complete (2026-12-02):** All 9 Phase 3 workstreams implemented and verified by **66/66** TS tests + **14/14** Python tests. Live PostgreSQL concurrency verification awaits `TEST_DATABASE_URL` (script exits `2` with `POSTGRES_UNAVAILABLE` when absent — never faked as pass).

1. **[DONE] Atomic Quota Reservation / Commit / Release / Refund** (`ISS-06`, `ISS-08`) — `QuotaReservation` + conditional CreditLot updates; no permanent charge on terminal failure; retries reuse reservation.
2. **[DONE] Credit Lots & Subscription Lifecycle** (`ISS-08`) — Stackable page packs; monthly vs prepaid separation; renew/cancel/past_due/upgrade without orphaning balances.
3. **[DONE] Razorpay PaymentEvent Inbox** — Idempotent webhook processing with Phase A security preserved.
4. **[DONE] Immutable Integer-Paise UsageLedger** — Compensating entries; guest vs org attribution.
5. **[DONE] PlanLimit Enforcement & Explicit Capture Source** (`ISS-07`) — `maxFileBytes` / `maxPagesPerJob` before expensive work; no filename billing inference.
6. **[DONE] Guest Trial Atomicity & Signup Conversion** (`ISS-16`) — Concurrent trial race-safe; conversion without free-job double-charge.
7. **[DONE] Authoritative Billing UI + Reconciliation** — Read-only audit by default; explicit repaired anomalies with AuditLog.
8. **[DONE] Migration `20261202000002_phase3_financial_integrity`** — Non-destructive; pre-flight duplicate halt; CreditLot backfill.

*Financial Exit Gate:* Code + FakeDb concurrency tests pass; production still requires `prisma migrate deploy`, `scripts/db_audit_duplicates.mjs`, optional `backfill_phase3_billing.mjs`, and `npm run test:pg` against disposable Postgres.

---

## Phase 4 — AI Extraction Intelligence (Completed 2026-12-02)

**Extraction Scope Complete (2026-12-02):** Classification, modular OCR, layout/line items, dual-path Gemini, Document Memory safety, Indian validation, evidence confidence, golden metrics + regression verified (**66/66** web, **37/37** worker). Live PG/R2/Redis CI and OpenAI adapter deferred.

1. **[DONE] Real `doc_type` classification** (`ISS-10`) — `classify.py` multi-signal; wired into `pipeline.py`.
2. **[DONE] Modular OCR + ParsedDocument + line items** (`ISS-11` partial) — Tesseract default; optional Paddle env; no blind replace; T2 still confidence-cap only.
3. **[DONE] Dual-path Gemini + anti-hallucination** (`ISS-12` partial) — `google-genai` preferred; OpenAI adapter → Phase 5.
4. **[DONE] Document Memory merge / failCount / quarantine** (`ISS-13`) — Template rules win; safe merge.
5. **[DONE] Indian validators + confidence** — Format/arithmetic only; nested under `confidenceJson`.
6. **[DONE] Golden metrics** — Production classifier + line-item F1 on synthetic fixtures (small-N limitation documented).

*Extraction Exit Gate:* Synthetic golden set meets BRD header/doc-type targets; population accuracy on real scans remains unmeasured.

---

## Phase 5 — Product Experience (Completed 2026-12-02)

**Product UX Scope Complete:** ISS-14/15 fixed; Business Desk IA; HITL corrections (no auto-memory); Document Memory read UI; billing/usage clarity; a11y shell. See [`PHASE_5_PRODUCT_EXPERIENCE.md`](./PHASE_5_PRODUCT_EXPERIENCE.md).

1. **[DONE] UX correctness** — Stable template keys; tool→template; session remount.
2. **[DONE] HITL lite** — Inline corrections + original snapshot; validation/confidence surfacing.
3. **[DONE] Business Desk tabs** — Schemas / Memory / Keys / Billing / Usage / Docs.
4. **[DONE] Schema designer polish** — Instructions, descriptions, JSON preview, clone draft.
5. **[PARTIAL] A11y / responsive** — Dialog semantics, focus rings, mobile tabs; full focus-trap & Playwright deferred.

*Product Exit Gate:* Web **72/72**, worker **37/37**, tsc/lint/golden pass. Live browser E2E still open.

---

## Phase 6 — Live CI, Extraction Hardening & Enterprise Expansion (Next)

1. **OpenAI Fallback Adapter** (`ISS-12` remainder).
2. **CI Pipeline & Live Infra** (`ISS-21`) — GHA + `test:pg` + Redis/MinIO.
3. **Worker Concurrency & OCR Perf** (`ISS-19`).
4. **API Parity** (`ISS-20`) — webhook outbox, `/v1/templates/{id}/*`.
5. **Team invites UI** — requires new invite APIs.
6. **Expanded golden set + Playwright product E2E.**
7. **Split-screen bbox review / batch upload** (former Phase D items).

---

## Phase D — World-Class Enterprise Expansion (Weeks 10+ | P3 Differentiators)

1. **Split-Screen Document Verification & Bounding-Box Highlights** (inline field editing + keyboard triage for low-confidence fields).
2. **Batch Multi-File Upload & Multi-Row Consolidated Excel Exports** (monthly GST invoice batching for CAs/SMEs).
3. **Team RBAC & Multi-Org Workspace Switcher** (invite `admin`/`member`/`api` users safely).
4. **Native India Accounting Connectors** (Tally Prime XML/JSON, Zoho Books, Google Sheets sync) & AI Schema Generator wizard.

---

## Dependency Sequence Map

```
[Phase A: Authz/Billing Security] ──► [Phase B: S3/R2 + Migrations + Atomic Billing]
                                                 │
                                                 ▼
[Phase C1: Worker Pool/Classify/T2/Validator] ──► [Phase C2: UX Tabs/Batch/Tests] ──► [Phase D: Split-Screen HITL + ERP Connectors]
```
