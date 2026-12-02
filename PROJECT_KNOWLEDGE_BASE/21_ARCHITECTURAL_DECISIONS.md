# 21 — Architectural Decision Records (ADRs)

> **Purpose:** Captures decisions explicitly locked in repo specs/commits alongside emergent architectural realities observed in source code.

---

### ADR-001: Single Extraction Engine for B2C and B2B
- **Status:** Accepted & Implemented (`BRD.md:14-31`, `ARCHITECTURE.md:25`)
- **Decision:** Use one Postgres `Job` lifecycle and one Python worker pipeline for both B2C Studio (`channel='b2c'`) and B2B REST API (`channel='b2b'`).
- **Consequences:** Eliminates duplicated OCR/AI pipelines; B2C pauses at `awaiting_selection` while B2B pre-fills `selectedFieldsJson` and proceeds straight through Stage 3.

### ADR-002: Frozen Stage 3 AI Boundary & Ordered Fallback Chain
- **Status:** Locked (`product-spec/brd/AI-EXTRACTION-LOCKED.md`, commit `bca972c`)
- **Decision:** Stages 0 (Classify), 1 (Parse/OCR), and 2 (Detect/Rules) must remain AI-free. Only Stage 3 (`extract.py`) calls LLMs, strictly via the `FieldExtractor` interface (`extract(text, fields, instruction)`), one provider at a time in env order (`GEMINI_API_KEY` worker-only; never persisted on `Job` or exposed to browser).
- **Consequences:** Prevents accidental token burn on digital/repeat docs; enables clean vendor swaps (`OpenAI` adapter pending).

### ADR-003: Exclude OCRia-nano Weights Without Commercial License
- **Status:** Locked (`BRD.md:207-210`, `BUILD-PLAN.md:7`)
- **Decision:** Do not ship `OCRia-nano-1` weights in v1 due to Open RAIL-M commercial SaaS restriction; adopt OCRia/LiteParse architectural patterns (`needs_ocr`, complexity routing, Pass-A/Pass-B split) on top of PyMuPDF + Tesseract (PaddleOCR planned).
- **Consequences:** Clean commercial licensing posture; current v1 OCR accuracy relies solely on Tesseract quality until PaddleOCR is integrated.

### ADR-004: Hybrid Next.js Control Plane + Python FastAPI Worker via Shared Postgres
- **Status:** Implemented (`README.md`, `apps/web/`, `apps/worker/`)
- **Decision:** Keep auth, quota, billing, templates, and REST APIs in Next.js (`apps/web`), and run document parsing/OCR/AI in Python (`apps/worker`) polling `Job` via Postgres `FOR UPDATE SKIP LOCKED` + best-effort HTTP push trigger.
- **Consequences:** Avoids running Python/OCR inside Node serverless paths and avoids standing up Redis/Celery prematurely; however, deploying `apps/web` to Netlify without shared R2/S3 storage currently breaks file handoff.

### ADR-005: JSON-in-TEXT Columns for Rapid Schema Iteration (Early v1)
- **Status:** Implemented with Future Migration Debt (`prisma/schema.prisma`, `DATA-MODEL.md:145`)
- **Decision:** Store `PageProfiles`, `DetectedFields`, `CustomFieldAttempts`, `extractedJson`, and `rulesJson` inside `TEXT` columns on `Job` and `Template` rather than normalized child tables (`PageProfile`, `DetectedField`, `CustomFieldAttempt`).
- **Consequences:** Fast P0–P6 shipping; delays SQL filtering/indexing over per-page tiers or per-field accuracy without migrating to `jsonb` or normalized tables.

### ADR-006: Freemium Model — Guest Cookie (1) + Lifetime Free (7) + Prepaid INR Page Packs
- **Status:** Superseded by ADR-017 (Phase 3 financial redesign); freemium product rules unchanged
- **Decision:** Track guest tries via `nunexa_guest` cookie hash, B2C/B2B free trials via shared 7-lifetime free jobs, and paid upgrades via Razorpay INR page packs + monthly plans (`1.5×` camera multiplier via explicit `captureSource`).
- **Consequences:** Product rules preserved; Phase 3 replaced mutable single-balance deduction with CreditLot + QuotaReservation.

### ADR-007: Duplicate Static Showcase Site on GitHub Pages
- **Status:** Implemented (`commit 311a188`, `3a84638`, `site/`)
- **Decision:** Maintain a standalone HTML/CSS mirror (`site/index.html`, `site/styles.css`) deployed via GitHub Actions so a public showcase lives on `github.io` free of Node hosting costs before launch.
- **Consequences:** Zero hosting cost during pre-launch; requires manual sync whenever Next.js copy/styling updates.

### ADR-008: Strict Session vs. Guest Job Access Control (`requireAuthorizedJob`)
- **Status:** Accepted & Implemented (Phase A, 2026-12-02)
- **Decision:** Extract job authorization into `apps/web/src/backend/job-access.ts` (`requireAuthorizedJob`). Authenticated users query strictly by `{ id, organizationId }`; unauthenticated callers require a valid UUID `nunexa_guest` cookie resolved to `GuestSession` (`deviceFingerprint`) and query strictly by `{ id, guestSessionId, userId: null }`, returning `401` if no session or guest cookie exists and `404` for cross-tenant/cross-guest lookups.
- **Consequences:** Eliminates cross-tenant IDOR without breaking legitimate guest flows; guests cannot attach organization templates.

### ADR-009: Fail-Closed Transactional Billing & Dedicated Internal Service Auth
- **Status:** Accepted & Implemented (Phase A, 2026-12-02)
- **Decision:** Require `RAZORPAY_WEBHOOK_SECRET` unconditionally (`503` if unset) and disallow test-mode billing in `NODE_ENV === 'production'`. Transition subscriptions from `pending -> active` atomically inside `db.$transaction` using conditional `updateMany` plus `razorpayPaymentId` uniqueness and amount/INR checks. Separate `INTERNAL_JOB_EVENT_SECRET` cleanly from `NEXTAUTH_SECRET` across both Node (`internal-auth.ts`) and Python (`security.py`), enforcing header-only timing-safe SHA-256 digest comparison (`X-Internal-Secret`) on all internal and worker endpoints.
- **Consequences:** Prevents free subscription activation, zero-balance replay, and web-session secret compromise escalating to worker/ops control; production deploys must configure `INTERNAL_JOB_EVENT_SECRET` and `RAZORPAY_WEBHOOK_SECRET`.

### ADR-010: Connection-Time DNS-Pinned SSRF Protection & Redirect Blocking
- **Status:** Accepted & Implemented (Phase A, 2026-12-02)
- **Decision:** Implement `apps/web/src/backend/ssrf.ts` (`validateWebhookUrl`, `deliverSafeWebhook`) using Node `http`/`https.request` with `agent: false`, a custom `net.connect` `lookup` callback validating every resolved IPv4/IPv6 address at connect time, and explicit non-following of 3xx redirects. Localhost/private testing requires explicit `ALLOW_LOCAL_WEBHOOKS=true` and is ignored in `NODE_ENV === 'production'`.
- **Consequences:** Closes TOCTOU DNS rebinding and redirect-based SSRF without third-party dependencies while preserving standard HTTPS webhooks and TLS SNI.

### ADR-011: Least-Privilege RBAC, API Scopes & Dependency-Free Security Regression Harness
- **Status:** Accepted & Implemented (Phase A, 2026-12-02)
- **Decision:** Enforce `OrganizationMember.role` via `scopesForSessionRole()` (`api-auth.ts`) plus route-level `admin` guards on `/api/templates*` mutations, `/api/v1/api-keys*`, `/api/v1/webhooks*`, and `/api/billing/checkout|confirm`, enforce `isPublished` on `/api/v1/extractions`, and establish a zero-dependency regression harness using `tsc -p tsconfig.test.json` + `node --test` (`FakeDb`) alongside Python `unittest` (`apps/worker/tests/test_security.py`).
- **Consequences:** Full automated regression coverage for Steps 1–5 with zero extra package installs; remaining non-security infra work (S3/R2, migrations, `next@15.1.0` upgrade) proceeds cleanly in Phase B.

### ADR-012: S3-Compatible Shared Storage Abstraction (Cloudflare R2 Primary / AWS S3 Compatible)
- **Status:** Accepted & Implemented (Phase 2 — WS1, 2026-12-02)
- **Decision:** Replace direct local disk writes with a `StorageProvider` interface (`LocalStorageProvider` for dev/tests, `S3StorageProvider` using `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` on web and `boto3` + pure-stdlib AWS SigV4 fallback on Python worker), keyed by tenant/guest-scoped object keys (`uploads/org_{orgId}/{jobId}/{safeName}` and `uploads/guest_{guestSessionId}/{jobId}/{safeName}`). Enforce fail-closed startup in `NODE_ENV=production` unless `STORAGE_PROVIDER=r2|s3`, keep all objects private, serve short-lived presigned URLs (`30..300s`) or `private, no-store` streams after ownership verification, configure `requestChecksumCalculation: 'WHEN_REQUIRED'` for Cloudflare R2 Node stream compatibility, and provide an idempotent SHA-256-verified migration CLI (`scripts/migrate_storage_to_s3.mjs`) with transitional legacy local fallback (`ALLOW_LEGACY_LOCAL_FALLBACK`).
- **Consequences:** Enables independent deployment of serverless/Node web instances and separate Python worker containers without shared local volumes; Cloudflare R2 eliminates egress fees while preserving clean AWS S3 portability via env configuration.

### ADR-013: Distributed Rate Limiting with Trusted Proxy IP Trust & Fail-Closed Production Policy
- **Status:** Accepted & Implemented (Phase 2 — WS2, 2026-12-02)
- **Decision:** Replace the in-memory `Map` rate limiter with a `RateLimitProvider` interface supporting atomic Lua sliding-window counters on `UpstashRedisRateLimitProvider` (HTTP REST, serverless-friendly) and `TcpRedisRateLimitProvider` (`ioredis` TCP/TLS), retaining `MemoryRateLimitProvider` strictly for dev/tests. Fail closed (`RateLimitConfigurationError`) in `NODE_ENV=production` if neither Upstash nor Redis is configured; apply explicit per-endpoint failure policies (`fail_closed` -> `503` on auth, guest uploads, job confirm, billing checkout/confirm, webhook registration, key management, and `/api/v1/*` mutations; `fail_open` on read endpoints & Razorpay webhook ingestion). Extract client IPs strictly per `TRUSTED_PROXY_MODE` (`none|netlify|cloudflare|xff`) and HMAC-SHA256 hash all rate-limit keys.
- **Consequences:** Prevents multi-instance bypass, `X-Forwarded-For` spoofing, and silent production fallback; sensitive public endpoints fail safely if Redis degrades.

### ADR-014: Replace `xlsx` with `exceljs` + `docx` and Neutralize CSV Formula Injection
- **Status:** Accepted & Implemented (Phase 2 — WS3, 2026-12-02)
- **Decision:** Upgrade `next` & `eslint-config-next` (`15.1.0 -> 15.5.29`) within Next 15 React 19 compatibility, uninstall unpatched `xlsx@0.18.5`, adopt `exceljs@^4.4.0` for multi-sheet XLSX export (with dedicated sheets for nested array fields), adopt `docx@^9.16.2` for genuine OpenXML `.docx` archives (also serving `?format=doc` as OpenXML `.docx`), neutralize CSV/XLSX formula prefixes (`=`, `+`, `-`, `@`, `\t`, `\r`), and enforce strict `Content-Disposition` filename sanitization.
- **Consequences:** Eliminates critical Next.js and high SheetJS vulnerabilities without breaking React 19/App Router compatibility; remaining transitive advisories (`postcss`, `@prisma/config`, `uuid@8` in `exceljs`) are documented as SemVer-major upstream items.

### ADR-015: Non-Destructive Prisma Migration Baseline & Deferral of Uniqueness Constraints Requiring Data Audit
- **Status:** Accepted & Implemented (Phase 2 — WS4, 2026-12-02)
- **Decision:** Establish `prisma/migrations/` with `20261202000000_init_baseline` matching the existing `db push` schema 1:1 plus `20261202000001_reliability_indexes` adding 7 non-destructive `CREATE INDEX IF NOT EXISTS` statements (`Job` polling, org listing, guest lookups, retention purge, active `Subscription`). Defer `UNIQUE` constraints on `UsageLedger.jobId` (until Phase 3 transactional billing idempotency + pre-check via `scripts/db_audit_duplicates.mjs`) and `ApiKey.keyPrefix` (32-bit random prefix intentionally disambiguated via `findMany` + `timingSafeHashMatch` without collision retry).
- **Consequences:** Existing `db push` environments adopt Prisma migrations non-destructively via `prisma migrate resolve --applied` followed by `prisma migrate deploy`, with zero risk of `P2002` regressions or data loss.

### ADR-016: Structured Secret-Redacted Logging, Correlation IDs, and Infrastructure-Level Guest Pool Isolation
- **Status:** Accepted & Implemented (Phase 2 — WS5 & WS6, 2026-12-02)
- **Decision:** Introduce `apps/web/src/backend/logger.ts`, `apps/web/src/backend/http.ts`, and `apps/worker/app/logging_utils.py` to propagate validated `X-Request-Id` correlation tokens, scrub credentials/API secrets/tokens/KYC/document payloads from logs, sanitize all unexpected `5xx` error responses via `handleRouteError`, and minimize `/api/health` + worker `/health`. For Guest Pool isolation, stop creating/attaching `"Guest Pool"` `Organization` rows on new guest uploads (leveraging nullable `Job.organizationId = null` alongside `guestSessionId`), guard `job-access.ts` / `GET /api/jobs` / `internal/job-events` / worker `extract.py` (`DocumentMemory`) against cross-guest or org cross-pollution, and defer guest billing/ledger redesign to Phase 3.
- **Consequences:** Eliminates internal error/stack leakage and shared-organization guest coupling without requiring risky Phase 2 billing schema rewrites.

### ADR-017: CreditLot Entitlements + QuotaReservation Billing Lifecycle (Phase 3)
- **Status:** Accepted & Implemented (Phase 3 — WS1–WS9, 2026-12-02)
- **Decision:** Replace the single mutable `Subscription.pagesRemainingMonth` as the sole balance source with stackable `CreditLot` entitlements (monthly subscription lots with expiry + non-expiring prepaid page packs). Deduct via `QuotaReservation` (`reserved → committed | released | refunded`) tied to `jobId` / idempotency keys. Expire entitlements in a **committed** transaction before reserve attempts so failed quota checks cannot roll back `entitlement_expired` ledger rows. Store monetary values in integer paise; make `UsageLedger` append-only (DB trigger + compensating entries). Fulfill Razorpay via durable `PaymentEvent` inbox while preserving Phase A HMAC/amount/currency/order/replay fail-closed checks. Enforce `PlanLimit.maxFileBytes` / `maxPagesPerJob` server-side; bill camera captures only via explicit `captureSource` metadata.
- **Consequences:** Concurrent requests cannot overspend; page-pack purchases no longer orphan prior balances; terminal failures release reservations; guests are ledger-isolated; reconciliation is read-only by default. Live PostgreSQL concurrency still required before claiming production financial readiness (`npm run test:pg`). See [`PHASE3_FINANCIAL_DESIGN.md`](./PHASE3_FINANCIAL_DESIGN.md).

### ADR-018: Phase 4 Extraction Intelligence — Classify, Modular OCR, Safe Memory, Evidence Confidence
- **Status:** Accepted & Implemented (Phase 4, 2026-12-02)
- **Decision:**
  1. Keep AI-EXTRACTION-LOCKED boundaries (Stages 0–2 AI-free).
  2. Replace hardcoded `doc_type=unknown` with multi-signal `classify.py` (explainable evidence; uncertain → unknown).
  3. Abstract OCR behind `ocr_provider.py` (Tesseract default; optional Paddle only when installed + justified).
  4. Introduce `ParsedDocument` layout model + heuristic `line_items.py` without inventing amounts.
  5. Document Memory: template rules win per field; merge-by-field upsert; `failCount` + quarantine; guests skipped.
  6. Dual-path Gemini SDK (`google-genai` preferred, legacy fallback); centralized prompts with anti-hallucination; drop hallucinated keys.
  7. Indian format/arithmetic validation without inventing totals or claiming government verification.
  8. Evidence-aware confidence bands — **not** calibrated probabilities.
- **Consequences:** Golden fixtures retain F1=1.0 on headers + line items (small synthetic set — not population accuracy). OpenAI adapter, full HITL UI, worker concurrency pool, and official GSTIN/PAN verification deferred to Phase 5. See [`PHASE4_EXTRACTION_DESIGN.md`](./PHASE4_EXTRACTION_DESIGN.md).
