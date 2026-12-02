# Security Audit (`audits/security-audit.md`)

> **Scope:** OWASP Top 10, authentication, authorization (RBAC & IDOR), input validation, webhook/payment security, SSRF, secrets management, and supply chain across `apps/web` and `apps/worker`.  
> **Status:** **Phase A Security Stabilisation + Phase 2 Infrastructure Hardening Complete** (updated 2026-12-02 after WS1–WS6 remediation: distributed rate limiting `SEC-07`, dependency/export hardening `SEC-08`, error/health/Guest Pool hardening `SEC-09`, and shared private cloud object storage, backed by 51 TS + 11 Python automated tests). Remaining items are documented in Sections 2–3.

---

## Executive Risk Summary (Post-Phase 2)

| Severity | Open | Fixed in Phase A + Phase 2 | Summary |
|---|---|---|---|
| **Critical (P0)** | 0 | 3 (`SEC-01`, `SEC-02`, `SEC-03`) | Cross-tenant IDOR, Razorpay webhook bypass, and unauthenticated worker `/jobs/{id}/process` remediated |
| **High (P1)** | 0 | 5 (`SEC-04`, `SEC-05`, `SEC-06`, `SEC-07`, `next@15.5.29`) | SSRF, RBAC/scopes, draft template restriction, prod test-checkout bypass, distributed rate limiting, and Next.js critical/high CVEs remediated |
| **Medium (P2)** | 0 (runtime) / 3 upstream transitive advisories | 3 (`SEC-08`, `SEC-09`, timing/filenames) | `xlsx@0.18.5` removed (`exceljs`/`docx`), CSV formula escaping, `"Guest Pool"` infra isolation, safe `5xx` error handling & minimal `/health` implemented; transitive `postcss`/`@prisma/config`/`uuid@8` require SemVer-major upstream jumps |
| **Low (P3)** | 1 | 1 (prefix multi-row matching) | Password complexity only checks length `>=8` |

---

## Detailed Findings

### SEC-01 [CRITICAL / P0 — FIXED IN PHASE A] — Unauthenticated Cross-Tenant IDOR on Job Read, Confirm, and Export
- **Category:** OWASP A01:2021 Broken Access Control (IDOR)
- **Previous Evidence:** `apps/web/src/app/api/jobs/[id]/route.ts`, `confirm/route.ts`, `export/route.ts` fell back to `{ where: { id } }` when unauthenticated.
- **Remediation Applied:** Created `apps/web/src/backend/job-access.ts` (`requireAuthorizedJob`) and `getGuestSessionFromCookie()` (`apps/web/src/backend/quota.ts`). Authenticated requests require `organizationId` match (`404` otherwise); unauthenticated callers require a valid UUID `nunexa_guest` cookie mapped to `GuestSession` (`401` if absent/invalid) and enforce `{ id, guestSessionId: guest.id, userId: null }`. Guests are also blocked from attaching org `template_id` in `POST /api/jobs` (`401`) and `confirm` (`404`). Verified by 7 tests in `apps/web/tests/step1-idor.test.ts`.

### SEC-02 [CRITICAL / P0 — FIXED IN PHASE A] — Razorpay Webhook Signature Verification Bypass & Replay
- **Category:** OWASP A07/A08 Payment Integrity & Authentication Bypass
- **Previous Evidence:** `apps/web/src/app/api/billing/razorpay/webhook/route.ts` skipped verification when `RAZORPAY_WEBHOOK_SECRET` was unset; `activateSubscription` checked `pagesRemainingMonth > 0` allowing zero-balance replays.
- **Remediation Applied:** Webhook fails closed (`503`) whenever `RAZORPAY_WEBHOOK_SECRET` is unset and validates HMAC-SHA256 over exact raw request bytes (`timingSafeEqual` on hex digests). Also verifies `payment.entity.id`, `order_id` consistency, `currency === 'INR'`, and exact `priceInrPaise` amount. `activateSubscription` executes inside `db.$transaction` with atomic `pending -> active` `updateMany`, rejects cross-order `razorpayPaymentId` reuse (`409 PAYMENT_REPLAY`), and never re-credits active subscriptions even if `pagesRemainingMonth === 0`. Verified by `apps/web/tests/step2-razorpay.test.ts`.

### SEC-03 [CRITICAL / P0 — FIXED IN PHASE A] — Unauthenticated Worker Control Plane & Secret Leakage in Query Strings
- **Category:** OWASP A01/A07 Broken Access Control / Sensitive Data Exposure
- **Previous Evidence:** `apps/worker/app/main.py` (`POST /jobs/{job_id}/process`) had no authentication; `GET /api/internal/ops` accepted `?secret=...`; internal auth fell back to `NEXTAUTH_SECRET`.
- **Remediation Applied:** Created `apps/web/src/backend/internal-auth.ts` and `apps/worker/app/security.py`. Enforces `X-Internal-Secret` using SHA-256 + `timingSafeEqual`/`hmac.compare_digest` on `/api/internal/job-events`, `/api/internal/ops`, and worker `POST /jobs/{job_id}/process`; rejects `?secret=` query parameters (`400 QUERY_SECRET_DISALLOWED`); fails closed (`503`) when `INTERNAL_JOB_EVENT_SECRET` is unset (never falling back to `NEXTAUTH_SECRET`); removes `upload_dir` from worker `/health`. Verified by `apps/web/tests/step3-internal-auth.test.ts` and `apps/worker/tests/test_security.py`.

### SEC-04 [HIGH / P1 — FIXED IN PHASE A] — Server-Side Request Forgery (SSRF) via Webhook URLs
- **Category:** OWASP A10:2021 SSRF
- **Previous Evidence:** `POST /api/v1/webhooks` checked only `/^https?:\/\//i`; `POST /api/v1/extractions` `webhook_url` had zero validation; `webhooks.ts` used default `fetch()`.
- **Remediation Applied:** Created `apps/web/src/backend/ssrf.ts` (`validateWebhookUrl`, `deliverSafeWebhook`) blocking localhost, internal suffixes, URL credentials, non-HTTPS in production, all private/loopback/link-local/CGNAT/multicast/metadata IPv4 and IPv6 ranges (including IPv4-mapped/NAT64/6to4/Teredo), DNS rebinding via connection-time `net.connect` `lookup` validation, and 3xx redirect following. Enforced on registration, `webhook_url` override, and webhook delivery. Verified by `apps/web/tests/step4-ssrf.test.ts`.

### SEC-05 [HIGH / P1 — FIXED IN PHASE A] — Missing RBAC Role Enforcement, Webhook Scope Checks & Draft Template Restriction
- **Category:** OWASP A01:2021 Broken Access Control
- **Previous Evidence:** `OrganizationMember.role` was ignored; `GET`/`DELETE /api/v1/webhooks` had no scope checks; `/api/v1/extractions` allowed unpublished draft templates.
- **Remediation Applied:** Updated `api-auth.ts`, `api-keys.ts`, `/api/v1/webhooks*`, `/api/v1/api-keys*`, `/api/v1/templates`, `/api/templates*`, `/api/billing/checkout|confirm`, and `/api/v1/extractions`. Enforces `webhooks:read`/`webhooks:write` scopes, maps `OrganizationMember.role` (`admin` vs `member`/`api`), restricts key/webhook/template-mutation/billing routes to `admin`, and returns `409 TEMPLATE_NOT_PUBLISHED` for unpublished templates on `POST /api/v1/extractions` (and for non-admin UI calls). Verified by `apps/web/tests/step5-rbac-scopes.test.ts`.

### SEC-06 [HIGH / P1 — FIXED IN PHASE A] — Production Test-Checkout Bypass Risk
- **Category:** Business Logic / Payment Security
- **Remediation Applied:** `isLocalTestBillingAllowed()` in `apps/web/src/backend/billing.ts` strictly requires `NODE_ENV !== 'production' && !razorpayConfigured() && ALLOW_TEST_BILLING !== 'false'`. In production without Razorpay keys, `/api/billing/checkout` and `/api/billing/confirm` fail closed (`503 BILLING_UNAVAILABLE`); in dev test mode, `/confirm` only accepts `order_test_*` orders. Verified in `apps/web/tests/step2-razorpay.test.ts`.

### SEC-07 [HIGH / P1 — FIXED IN PHASE 2 (WS2)] — Distributed Rate Limiting & Trusted Proxy IP Extraction
- **Category:** OWASP A04/A07 Brute-Force, Credential Stuffing & Quota Abuse
- **Remediation Applied:** Replaced in-memory `Map` rate limiting with `apps/web/src/backend/rate-limit/` supporting `UpstashRedisRateLimitProvider` and `TcpRedisRateLimitProvider` (`ioredis` atomic Lua), failing closed in `NODE_ENV=production` without Redis. Enforced across `/api/auth/signup`, NextAuth `authorize` + `/api/auth/[...nextauth]`, `/api/jobs` guest & auth uploads, `/api/jobs/[id]/confirm`, `/api/billing/*`, and `/api/v1/*` with HMAC-hashed keys and trusted proxy IP parsing (`TRUSTED_PROXY_MODE`). Verified in `apps/web/tests/phase2-ratelimit.test.ts`.

### SEC-08 [MEDIUM / P2 — FIXED IN PHASE 2 (WS3)] — Dependency Remediation & Export Injection Defense
- **Category:** OWASP A03 Injection & A06 Vulnerable Components
- **Remediation Applied:** Upgraded `next` & `eslint-config-next` (`15.1.0 -> 15.5.29`, 0 critical), uninstalled `xlsx@0.18.5`, implemented `exceljs` XLSX and `docx` OpenXML DOCX generation (`apps/web/src/backend/export.ts`), escaped leading `=`, `+`, `-`, `@`, `\t`, `\r` formula triggers in CSV/XLSX, and sanitized `Content-Disposition` headers. Remaining transitive advisories (`postcss`, `@prisma/config`, `uuid@8` inside `exceljs`) require SemVer-major bumps and do not execute untrusted CSS/CLI inputs at runtime. Verified in `apps/web/tests/phase2-exports.test.ts`.

### SEC-09 [MEDIUM / P2 — FIXED IN PHASE 2 (WS5 & WS6)] — Guest Pool Isolation, Correlation IDs & Safe Error Responses
- **Category:** OWASP A05 Security Misconfiguration & Cryptographic Hygiene
- **Remediation Applied:**
  - `apps/web/src/backend/logger.ts`, `http.ts`, `apps/worker/app/logging_utils.py`: Added secret/KYC-redacting structured JSON logs, `X-Request-Id` correlation, sanitized `5xx` error responses (`handleRouteError`), and minimal `/api/health` + worker `/health`.
  - `apps/web/src/app/api/jobs/route.ts`, `job-access.ts`, `internal/job-events/route.ts`, `apps/worker/app/extract.py`: Eliminated `"Guest Pool"` org creation/attachment for new guest uploads (`organizationId: null`), blocked org sessions from legacy guest jobs, excluded guest events from `UsageLedger`/org webhooks, and guarded `DocumentMemory` when `organization_id is None`. Verified in `phase2-errors-logging.test.ts`, `phase2-guest-isolation.test.ts`, `test_logging_health.py`, and `test_guest_isolation.py`.

---

## Security Controls Verified Working
- **Magic-byte sniffing (`file-sniff.ts`):** Prevents arbitrary `.html`, `.svg`, `.exe`, or script uploads disguised as `application/pdf` or `image/png`.
- **API Key Hashing (`api-keys.ts`):** Plaintext secret shown once on creation; stored as SHA-256 hex digest.
- **Outbound Webhook Signatures (`webhooks.ts`):** HMAC-SHA256 `${timestamp}.${rawBody}`.
- **Secret Isolation (`gemini_flash_lite.py`):** AI API key never sent to browser or persisted on DB records.
- **Original Document Deletion (`main.py:224-225`):** Deletes source binary immediately after extraction completes.
