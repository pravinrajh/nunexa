# 18 — Known Issues & Technical Debt Register

> **Confidence:** High — Every item is directly verified in source files with exact file paths and line references.

---

## Severity Legend
- **Critical (P0):** Security exploit, cross-tenant breach, free billing bypass, or production outage risk.
- **High (P1):** Functional bug breaking core workflows, wrong metering/billing, or misleading UI behavior.
- **Medium (P2):** Maintainability, performance, incomplete spec parity, or observability debt.
- **Low (P3):** Cleanup, dead files, cosmetic UX polish.

---

## Verified Issues Catalog

| ID | Severity | Area | Summary & Exact Code Evidence |
|---|---|---|---|
| **ISS-01** | **FIXED (Phase A)** | Security / Authz | **Unauthenticated Cross-Tenant IDOR:** Fixed via `requireAuthorizedJob()` (`job-access.ts`) + verified `nunexa_guest` cookie (`quota.ts`). Tested in `step1-idor.test.ts`. |
| **ISS-02** | **FIXED (Phase A)** | Security / Billing | **Razorpay Webhook Bypass & Replay:** Fixed fail-closed webhook (`503`), raw HMAC verification, amount/currency/order verification, and atomic `$transaction` replay guard (`billing.ts`, `razorpay/webhook/route.ts`). Tested in `step2-razorpay.test.ts`. |
| **ISS-03** | **FIXED (Phase 2 — WS1)** | Infra / Deploy | **Shared Object Storage & Independent Deployments:** Built `StorageProvider` (`LocalStorageProvider`, `S3StorageProvider` for R2/S3) across both `apps/web/src/backend/storage/` and `apps/worker/app/storage.py`, private presigned URLs (`30..300s`), streaming download routes, prod fail-closed guard, and idempotent `migrate_storage_to_s3.mjs` migration. *(Live S3/R2 creds still needed at deploy time.)* |
| **ISS-04** | **FIXED (Phase A)** | Security / Worker | **Unauthenticated Worker Endpoints & Query Secret Leak:** Fixed via dedicated `INTERNAL_JOB_EVENT_SECRET`, timing-safe `X-Internal-Secret` on worker `/jobs/{id}/process` (`security.py`, `main.py`), web internal endpoints (`internal-auth.ts`), `?secret=` rejection, and no `NEXTAUTH_SECRET` fallback. Tested in `step3-internal-auth.test.ts` & `test_security.py`. |
| **ISS-05** | **FIXED (Phase A)** | Security / SSRF | **Unrestricted Webhook SSRF:** Fixed via `ssrf.ts` (`validateWebhookUrl`, `deliverSafeWebhook`) blocking private/metadata/loopback IPs, DNS rebinding via connect-time `lookup`, and 3xx redirects on registration, override, and delivery. Tested in `step4-ssrf.test.ts`. |
| **ISS-06** | **FIXED (Phase 3)** | Billing / Quotas | **Failed Jobs No Longer Permanently Charge:** Quota is reserved via `QuotaReservation`; committed only on successful extraction; released on terminal failure/cancel/stuck sweep; retries reuse the same reservation (`quota.ts`, `job-events`, worker transient vs terminal handling). |
| **ISS-07** | **FIXED (Phase 3)** | Billing / Limits | **`PlanLimit.maxFileBytes` & `maxPagesPerJob` Enforced:** Server-side validation before storage (`validateUploadAgainstPlanLimits`) and again in the worker before OCR (`PlanLimitExceededError`); client `page_count` is never trusted. |
| **ISS-08** | **FIXED (Phase 3)** | Billing / Subscriptions | **Credit Lots + Atomic Consume:** Stackable `CreditLot` entitlements prevent pack orphaning; conditional `updateMany` + serialized transactions prevent concurrent overspend; FEFO→FIFO consumption order documented in `PHASE3_FINANCIAL_DESIGN.md`. |
| **ISS-09** | **FIXED (Phase A)** | Billing / Prod Safety | **Silent Production Test-Checkout Mode:** Fixed via `isLocalTestBillingAllowed()` failing closed (`503`) in `NODE_ENV === 'production'` when Razorpay keys are unset (`billing.ts`, `checkout/route.ts`, `confirm/route.ts`). Tested in `step2-razorpay.test.ts`. |
| **ISS-10** | **FIXED (Phase 4)** | Pipeline / Classify | **Real `doc_type` classification:** `classify.py` multi-signal classifier wired into `pipeline.py`; golden metrics use production `guess_doc_family`. |
| **ISS-11** | **PARTIALLY FIXED (Phase 4)** | Pipeline / OCR & T2 | **Modular OCR + layout:** `ocr_provider.py` + `ParsedDocument` + `line_items.py`. Tesseract remains default; optional Paddle behind env (not installed by default — no blind replace). T2 still caps confidence (no vision LLM in Stages 0–2). |
| **ISS-12** | **PARTIALLY FIXED (Phase 4)** | Stage 3 / AI | **Dual-path Gemini SDK:** `google-genai` preferred with legacy `google-generativeai` fallback; anti-hallucination prompts. **OpenAI adapter still missing** (Phase 5). |
| **ISS-13** | **FIXED (Phase 4)** | T3 / Memory | **Safe merge + failCount:** Template rules win; `merge_rules`; `record_memory_failure` / quarantine; partial learning cannot destroy existing rules. |
| **ISS-14** | **FIXED (Phase 5)** | Frontend UX | **Stable template field keys:** `clientId` on field rows; no longer `key={`${f.name}-${idx}`}`. |
| **ISS-15** | **FIXED (Phase 5)** | Frontend UX | **Tool cards + auth sync:** Tool → matching template `document_type`; ExtractPanel remounts/refetches on `sessionKey`. |
| **ISS-16** | **FIXED (Phase A + Phase 2 WS6 + Phase 3)** | Security / Authz / Guest Billing | **Guest Isolation Complete:** Phase 2 infra isolation + Phase 3 atomic guest trial (`reservedJobs`), isolated guest `UsageLedger` (`guestSessionId`, `organizationId=null`), concurrent trial race protection, and signup conversion (`linkGuestSessionOnSignup`) without duplicating ledger or consuming the new user's 7 free jobs. |
| **ISS-17** | **PARTIALLY FIXED (Phase 2 WS4 + Phase 3)** | Database | **Phase 3 Financial Schema Migrated:** Added `20261202000002_phase3_financial_integrity` (`CreditLot`, `QuotaReservation`, `PaymentEvent`, UsageLedger immutability trigger, unique payment/idempotency constraints, safe CreditLot backfill). Live `prisma migrate deploy` still required on target Postgres. `ApiKey.keyPrefix` redesign and DocumentMemory FKs remain open. |
| **ISS-18** | **FIXED (Phase A + Phase 2 WS3)** | Security / Supply Chain | **`next@15.5.29`, `exceljs` + `docx` Exports & CSV Escaping:** `Content-Disposition` filename sanitization (Phase A), `next` upgraded `15.1.0 -> 15.5.29` (0 critical), `xlsx@0.18.5` uninstalled & replaced with `exceljs@^4.4.0`, openXML `.docx` via `docx@^9.16.2`, and CSV formula-injection neutralization (`=`, `+`, `-`, `@`, `\t`, `\r`). *(Transitive `postcss`/`@prisma/config`/`uuid` advisories require SemVer-major bumps.)* |
| **ISS-19** | **PARTIALLY FIXED (Phase 2 + Phase 4)** | Performance | **Rate limiting done; worker concurrency still open:** Phase 4 avoided unbounded parallel OCR/LLM; deterministic rules preferred to cut AI cost. `psycopg_pool` + concurrent semaphore + numpy deskew remain Phase 5. |
| **ISS-20** | **PARTIALLY FIXED (Phase 4)** | Specs / API Parity | **Validation nested in `confidenceJson`:** `_validation` / `_field_evidence` stored without schema migration. Dedicated `Job.validationJson` column, `/v1/templates/{id}/*`, webhook retries, `Template.primaryModel` honor still open. |
| **ISS-21** | **PARTIALLY FIXED (Phase A–4)** | Quality / Testing | **Extraction regression expanded:** Web **66/66**, Worker **37/37**, golden metrics (incl. line-item F1 on fixtures). Live PG/Redis/R2/CI/E2E still not executed on this host. |
| **ISS-022** | **P3** | Tech Debt / Cleanup | **Unused Artifacts & Dead Code:** `neon.ts`, `@neon/env`, `httpx`, `python-multipart`, `apps/web/public/*.svg`, mismatched root vs web `prisma` version (`^6.11.1` vs `^6.19.3`), hardcoded `phase: "P6"` strings. *(Camera filename billing inference removed in Phase 3 — uses explicit `captureSource`.)* |
