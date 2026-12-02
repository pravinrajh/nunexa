# 07 — User Roles & Permissions Matrix

> **Confidence:** High — Verified against `auth.ts`, `session.ts`, `api-auth.ts`, `api-keys.ts`, and every API route handler.

---

## 1. Personas & Actor Types

| Actor | Auth Mechanism | Tenant Scope | Intended Privileges |
|---|---|---|---|
| **Guest** | Cookie `nunexa_guest` -> SHA-256 `GuestSession` | Shared `"Guest Pool"` org + `guestSessionId` | 1 extraction via B2C Studio, confirm fields, export result |
| **Authenticated User (`admin`)** | NextAuth JWT (`CredentialsProvider`) | `Organization` created at signup | Studio, Document shelf, Templates CRUD/Publish, API Keys, Webhooks, Billing, Usage |
| **Org Member (`member`)** | NextAuth JWT (`OrganizationMember.role`) | Assigned `Organization` | Extractions + workflows (`extract:*`, `workflows:*`), templates read, usage; **blocked from keys/webhooks/billing/member admin** |
| **Org API Role (`api` / synonym `developer`)** | NextAuth JWT | Assigned `Organization` | Same as member for session scopes |
| **Org Viewer (`viewer`)** | NextAuth JWT | Assigned `Organization` | Read-only: `extract:read`, `templates:read`, `usage:read`, `workflows:read` |
| **B2B Integrator (`api_key`)** | `Authorization: Bearer nx_live_<prefix>_<secret>` | `ApiKey.organizationId` | Scoped `/api/v1/*` (never `/api/v1/api-keys*`) |
| **Owner synonym** | Maps to `admin` via `normalizeOrgRole` | — | Product synonym only |
| **System / Cron / Worker** | Header `X-Internal-Secret` only (no `?secret=`) | Global (`ops.ts`, `job-events`, worker `/process`) | Trigger usage/webhook events, enqueue worker processing, sweep stuck jobs, purge expired payloads |
| **Razorpay Webhook** | Header `X-Razorpay-Signature` (required; fail-closed `503`) | Matched via `razorpayOrderId` + atomic tx | Activate pending `Subscription` on verified `payment.captured` / `order.paid` |

---

## 2. API Key Scopes (`apps/web/src/backend/api-keys.ts` & `api-auth.ts`)

- **Default scopes granted on `createApiKey()` (`api-keys.ts`):**
  `extract:write`, `extract:read`, `templates:read`, `templates:write`, `webhooks:read`, `webhooks:write`, `usage:read`, `workflows:read`, `workflows:write`. Optional `metrics:read`. (`keys:*` / `billing:write` never granted to API keys.) See `PHASE6_MULTI_TENANT_RBAC.md`.
- **Enforcement on `/api/v1/*` (`api-auth.ts`):**
  - `POST /api/v1/extractions` -> requires `extract:write` (and `tmpl.isPublished === true`)
  - `GET /api/v1/extractions`, `GET /api/v1/extractions/[id]`, `GET /api/v1/extractions/[id]/export` -> requires `extract:read`
  - `POST /api/v1/extractions/[id]/confirm-fields` -> requires `extract:write`
  - `GET /api/v1/templates` -> requires `templates:read`
  - `POST /api/v1/templates` -> requires `templates:write` (and `admin` role for sessions)
  - `GET /api/v1/webhooks` -> requires `webhooks:read` or `webhooks:write` (and `admin` role for sessions)
  - `POST /api/v1/webhooks`, `DELETE /api/v1/webhooks/[id]` -> requires `webhooks:write` (and `admin` role for sessions)
  - `GET /api/v1/usage` -> requires `usage:read`
  - `GET/POST /api/v1/api-keys`, `DELETE /api/v1/api-keys/[id]` -> requires `keys:read`/`keys:write`, `kind === 'session'`, and `role === 'admin'` (`403` for API keys and non-admins)

---

## 3. Effective Permission Matrix (Post-Phase A)

| Operation / Endpoint | Guest (No Cookie / Cookie) | Signed-in User (`session`) | API Key (`api_key`) | Security Enforcement Notes |
|---|---|---|---|---|
| `POST /api/jobs` | Allowed (1/UUID cookie; cannot pass `template_id`) | Allowed (org `member`/`admin`; drafts allowed for `admin` only) | No | Magic-byte sniff; guest `template_id` -> `401` |
| `GET /api/jobs` | `401` | Org-scoped list (30) | No | — |
| `GET /api/jobs/[id]` | **`401` without cookie; `404` if not owner** | Org-scoped (`404` cross-org) | No | Enforced by `requireAuthorizedJob()` (`job-access.ts`) |
| `POST /api/jobs/[id]/confirm` | **`401` / `404`; cannot attach org `template_id`** | Org-scoped (`admin` for drafts) | No | Enforced by `requireAuthorizedJob()` |
| `GET /api/jobs/[id]/export` | **`401` without cookie; `404` if not owner** | Org-scoped (`404` cross-org) | No | Enforced by `requireAuthorizedJob()` + filename sanitization |
| `GET /api/templates*` | `401` | Org-scoped (`admin` seeds defaults on `?seed=1`) | Via `/v1/templates` (`templates:read`) | — |
| `POST/PATCH/DELETE /api/templates*` & `/publish` | `401` | **`role === 'admin'` required (`403` otherwise)** | `POST /v1/templates` requires `templates:write` | Published templates immutable on `PATCH` (`409`) |
| `POST /api/v1/extractions` | `401` | `extract:write` (`admin`/`member`/`api`) | `extract:write` | **Requires `tmpl.isPublished === true` (`409 TEMPLATE_NOT_PUBLISHED`)** + SSRF check on `webhook_url` |
| `GET/POST/DELETE /api/v1/webhooks*` | `401` | **`role === 'admin'` required (`403` otherwise)** | `webhooks:read`/`write` (`GET`), `webhooks:write` (`POST`/`DELETE`) | SSRF URL/DNS/redirect validation (`ssrf.ts`) |
| `POST /api/billing/checkout|confirm` | `401` | **`role === 'admin'` required (`403` otherwise)** | No | Fails closed (`503`) in production if Razorpay unconfigured; atomic tx idempotency |
| `POST /api/billing/razorpay/webhook` | Fails closed (`503` if unset, `401` bad HMAC) | N/A | N/A | Raw-body HMAC-SHA256 + amount/currency/order verification |
| `POST /jobs/{id}/process` (Worker) | **`401` / `503`** | **`401` / `503`** | **`401` / `503`** | Requires `X-Internal-Secret` matching `INTERNAL_JOB_EVENT_SECRET` |

---

## 4. Record-Level Access Control Summary

- **Enforced Org & Guest Scoping:** `/api/jobs/[id]*` (`job-access.ts`), `/api/templates/[id]/*`, `/api/v1/extractions/*`, `/api/v1/webhooks/*`, `/api/v1/api-keys/*`, `/api/v1/usage`, `/api/billing/confirm`, `/api/jobs` (`GET`).
- **Role-Based Access Control (`OrganizationMember.role`):** Enforced across `/api/templates*`, `/api/v1/*` (`scopesForSessionRole()` in `api-auth.ts`), and `/api/billing/checkout|confirm`.
- **Remaining Gap:** Guest uploads still store `"Guest Pool"` as placeholder `Job.organizationId` in Postgres (access control uses `guestSessionId` + `userId: null`).
