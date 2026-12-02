# 13 — Authentication & Security Architecture

> **Confidence:** High — Audited directly against `auth.ts`, `api-auth.ts`, `api-keys.ts`, `file-sniff.ts`, `webhooks.ts`, `billing.ts`, and all 24 API routes.

---

## 1. Authentication Mechanisms

### A. User Sessions (B2C & B2B Dashboard)
- **Provider:** NextAuth `4.24.15` `CredentialsProvider` (`apps/web/src/backend/auth.ts:13-33`).
- **Password Hashing:** `bcryptjs` with salt rounds `12` (`signup/route.ts:41`).
- **Session Storage:** Signed JWT cookie (`strategy: 'jwt'`, signed with `NEXTAUTH_SECRET`).
- **Tenant Resolution (`auth.ts:43-58`):** `session` callback fetches the oldest active `OrganizationMember` for `token.userId`, attaching `organizationId`, `role`, and `organizationName` to `session.user`.

### B. B2B API Key Authentication
- **Key Format:** `nx_live_<8_hex_chars>_<24_bytes_base64url>` (`api-keys.ts`).
- **Storage:** Only `keyPrefix` (first 8 hex chars) and `SHA-256(secret)` (`secretHash`) are stored; raw secret is returned once on creation (`v1/api-keys/route.ts`).
- **Validation (`api-auth.ts`):** Queries `ApiKey` candidates by `keyPrefix` (`findMany`), verifies secrets using `timingSafeHashMatch()` (`crypto.timingSafeEqual`), checks `status === 'active'`, `expiresAt`, and `60 req/min` rate limit, updates `lastUsedAt` asynchronously, and checks required scopes (`checkScopes`).

### C. Guest Identity & Job Ownership
- Cookie `nunexa_guest` (`httpOnly: true`, `sameSite: 'lax'`, `secure` when `NEXTAUTH_URL` is HTTPS, `maxAge: 1 year`, strict UUID format enforced), SHA-256 hashed (`[:32]`) into `GuestSession.deviceFingerprint` (`quota.ts`).
- `requireAuthorizedJob(jobId)` (`job-access.ts`) enforces strict ownership: authenticated users query by `{ id, organizationId }`; unauthenticated callers require a valid `nunexa_guest` cookie mapped to `GuestSession` (`401` otherwise) and query by `{ id, guestSessionId, userId: null }`.

### D. Internal Worker-to-Web & Cron Auth
- Header `X-Internal-Secret` validated with SHA-256 + constant-time compare (`timingSafeEqual` in `internal-auth.ts`, `hmac.compare_digest` in `apps/worker/app/security.py`) against `INTERNAL_JOB_EVENT_SECRET` (or `INTERNAL_SERVICE_SECRET`).
- **No `NEXTAUTH_SECRET` fallback;** URL query `?secret=` is rejected (`400 QUERY_SECRET_DISALLOWED`). Both web internal routes and worker `POST /jobs/{job_id}/process` fail closed (`503`) if unconfigured.

---

## 2. Phase A Security Posture & Remaining Findings

*(Full history & evidence in [`audits/security-audit.md`](./audits/security-audit.md).)*

### Remediated in Phase A (2026-12-02)
1. **Cross-Tenant IDOR (`jobs/[id]*`):** Enforced `organizationId` or verified `nunexa_guest` `GuestSession` ownership (`job-access.ts`, `quota.ts`); blocked guest `template_id` attachment.
2. **Razorpay Webhook & Checkout Integrity (`billing.ts`, `billing/*`):** Webhook fails closed (`503`) when `RAZORPAY_WEBHOOK_SECRET` is unset, verifies raw-body HMAC-SHA256 + amount/currency/order matching, blocks production test-mode bypasses (`503`), and prevents duplicate/zero-balance replay via atomic `db.$transaction`.
3. **Worker & Internal Service Auth (`internal-auth.ts`, `security.py`, `main.py`, `notify.py`):** Dedicated `INTERNAL_JOB_EVENT_SECRET`, constant-time header verification across web & worker `/jobs/{job_id}/process`, `?secret=` disallowed, `NEXTAUTH_SECRET` fallback removed, `upload_dir` removed from `/health`.
4. **Outbound Webhook SSRF (`ssrf.ts`, `webhooks.ts`, `v1/webhooks`, `v1/extractions`):** Enforces HTTPS in production, blocks localhost/private/link-local/CGNAT/metadata/tunneled IPv4+IPv6 ranges, pins DNS at TCP connect time via `net.connect` `lookup` (blocking DNS rebinding), and prevents 3xx redirect following.
5. **RBAC, API Scopes & Draft Template Isolation (`api-auth.ts`, `api-keys.ts`, `/api/templates*`, `/api/v1/*`, `/api/billing/*`):** Enforces `webhooks:read`/`webhooks:write` scopes, enforces `OrganizationMember.role === 'admin'` on key/webhook/template-mutation/billing routes, and requires `tmpl.isPublished === true` on `POST /api/v1/extractions` (`409 TEMPLATE_NOT_PUBLISHED`).

### Remaining Open Risks (Phase B+)
1. **[P1 HIGH] Next.js `15.1.0` CVE & Public/Auth Rate Limiting:** Upgrade `next@15.1.0` (`CVE-2025-66478`), and add distributed/persistent rate limiting to `/api/auth/*`, `/api/jobs`, and `/api/billing/*` (`rate-limit.ts` remains in-memory for `/api/v1/*`).
2. **[P2 MEDIUM] Vulnerable `xlsx@0.18.5`, CSV Formula Injection & Raw Error Exposure:** Replace `xlsx` with `exceljs` and HTML `.doc` with `docx`; escape `=`, `+`, `-`, `@` in CSV exports (`Content-Disposition` filename injection fixed in Phase A); scrub `err.message` from `500` responses; isolate `"Guest Pool"` org.

---

## 3. Security Strengths Already Present

- **Magic-Byte Upload Sniffing (`file-sniff.ts`):** Checks PDF, PNG, JPEG, WEBP, TIFF binary headers regardless of client MIME claim.
- **API Key Hashing & One-Time Secret Display (`api-keys.ts`):** Stores SHA-256 secret hashes, masks keys as `nx_live_<prefix>_…` after creation.
- **HMAC-SHA256 Signed Outbound Webhooks (`webhooks.ts`):** Signs `${timestamp}.${rawBody}` using `crypto.createHmac('sha256', secret)`.
- **Timing-Safe Payment Signature Check (`billing.ts:127-131`):** Uses `timingSafeEqual` on Razorpay checkout and webhook HMAC verification (when secret is present).
- **Worker Secret Boundary:** `GEMINI_API_KEY` stays exclusively in Python worker env; never exposed to `NEXT_PUBLIC_*`, API responses, or `Job` records.
- **Original Binary Deletion:** Uploaded documents are deleted immediately after Stage 3 completion (`main.py:224-225`).
