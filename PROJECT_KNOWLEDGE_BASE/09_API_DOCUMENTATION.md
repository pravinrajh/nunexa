# 09 — API Documentation (Verified Against Route Handlers)

> **Confidence:** High — Documented directly from all 24 Next.js Route Handlers (`apps/web/src/app/api/**`) and `apps/worker/app/main.py`.

---

## 1. Conventions & Error Envelope

- **Error envelope (most endpoints):** `{ "error": { "code": "<CODE>", "message": "<text>" } }`
- **Auth modes:**
  - **Session:** NextAuth JWT cookie (`requireSession()` -> checks `session.user.id && session.user.organizationId`).
  - **API Key / Hybrid (`requireApiAuth`):** `Authorization: Bearer nx_live_<prefix>_<secret>`, with NextAuth session fallback for dashboard usage.
  - **Internal Secret:** Header `X-Internal-Secret` matched in constant time against `INTERNAL_JOB_EVENT_SECRET` (or `INTERNAL_SERVICE_SECRET`). **No `NEXTAUTH_SECRET` fallback;** URL `?secret=` rejected (`400`).

---

## 2. Health & Auth Endpoints

| Method & Path | Auth | Request | Response | File |
|---|---|---|---|---|
| `GET /api/health` | Public | — | `200` `{ ok: true, service: "nunexa-web", phase: "P6", database: "up" }` or `503` | `api/health/route.ts` |
| `GET\|POST /api/auth/[...nextauth]` | Public | NextAuth Credentials (`email`, `password`) | JWT session cookie | `api/auth/[...nextauth]/route.ts` |
| `POST /api/auth/signup` | Public | JSON `{ email, password, name?, orgName? }` | `201` `{ user_id, email, organization_id, organization_name, role: "admin" }`, `409 EMAIL_TAKEN`, `422` | `api/auth/signup/route.ts` |

---

## 3. B2C / Studio Job Endpoints (`/api/jobs`)

| Method & Path | Auth | Request | Response & Notes | File |
|---|---|---|---|---|
| `GET /api/jobs` | Session | — | `200` `{ jobs: [...30], quota: { free_used, free_limit, plan_code, mode, pages_remaining, checkout_required } }` | `api/jobs/route.ts:13-48` |
| `POST /api/jobs` | Session OR Guest cookie | Multipart `file`, optional `template_id` (auth only; published or admin) | `202` `{ job_id, status: "queued", status_url }`; `401` guest `template_id`; `402` quota; `409` unpublished (non-admin) | `api/jobs/route.ts` |
| `GET /api/jobs/[id]` | Session (org) OR verified `nunexa_guest` cookie | Path `id` | `200` full job detail (`401` if unauthenticated, `404` if not owner) | `api/jobs/[id]/route.ts` |
| `POST /api/jobs/[id]/confirm` | Session (org) OR verified `nunexa_guest` cookie | JSON `{ selected_fields[], custom_fields?, template_id? }` | Requires `status === 'awaiting_selection'`; sets `queued_extract`; returns `202` (`401`/`404`) | `api/jobs/[id]/confirm/route.ts` |
| `GET /api/jobs/[id]/export` | Session (org) OR verified `nunexa_guest` cookie | `?format=json\|csv\|xlsx\|docx\|doc` | File download attachment with sanitized filename (`401`/`404`) | `api/jobs/[id]/export/route.ts` |

---

## 4. Template Management Endpoints (`/api/templates`)

| Method & Path | Auth | Request | Response & Notes | File |
|---|---|---|---|---|
| `GET /api/templates` | Session | Optional `?seed=1` (seeds starter templates when `role === 'admin'`) | `200` `{ templates: [...] }` | `api/templates/route.ts` |
| `POST /api/templates` | Session (`admin` only) | JSON `{ name, document_type?, fields?, extraction_rules?, instructions? }` | `201` `{ template }` (`403` non-admin) | `api/templates/route.ts` |
| `GET /api/templates/[id]` | Session (org) | Path `id` | `200` `{ template }` or `404` | `api/templates/[id]/route.ts` |
| `PATCH /api/templates/[id]` | Session (`admin` only) | JSON partial (`name`, `document_type`, `fields`, `extraction_rules`, `instructions`) | `200` `{ template }`; `403` non-admin; `409 TEMPLATE_LOCKED` if `isPublished` | `api/templates/[id]/route.ts` |
| `DELETE /api/templates/[id]` | Session (`admin` only) | Path `id` | `200` `{ ok: true }`; `403` non-admin | `api/templates/[id]/route.ts` |
| `POST /api/templates/[id]/publish` | Session (`admin` only) | Path `id` | Validates `fields.length >= 1`, sets `isPublished: true`; `403` non-admin | `api/templates/[id]/publish/route.ts` |

---

## 5. Billing Endpoints (`/api/billing`)

| Method & Path | Auth | Request | Response & Notes | File |
|---|---|---|---|---|
| `GET /api/billing/plans` | Public | — | `200` `{ plans: [b2b, pro, starter], razorpay_configured, test_mode }` | `api/billing/plans/route.ts` |
| `GET /api/billing/status` | Session | — | `200` `{ quota, subscription, plans, ledger: { jobs, billable_pages, cost_inr_estimate }, razorpay_configured, test_mode }` | `api/billing/status/route.ts` |
| `POST /api/billing/checkout` | Session (`admin` only) | JSON `{ plan_code }` | `201` `{ checkout }` (`503 BILLING_UNAVAILABLE` in prod if unconfigured) | `api/billing/checkout/route.ts` |
| `POST /api/billing/confirm` | Session (`admin` only) | JSON `{ order_id, payment_id?, signature? }` | Verifies Razorpay HMAC (dev test mode restricted to `NODE_ENV !== 'production'` & `order_test_*`), atomic tx idempotency | `api/billing/confirm/route.ts` |
| `POST /api/billing/razorpay/webhook` | `X-Razorpay-Signature` (required; `503` if secret unset) | Razorpay `payment.captured` / `order.paid` JSON | Verifies raw-body HMAC-SHA256, amount/INR/order match, calls atomic `activateSubscription({ fromWebhook: true })` | `api/billing/razorpay/webhook/route.ts` |

---

## 6. Public B2B REST API (`/api/v1`)

All `/api/v1/*` routes call `requireApiAuth` (`60 req/min` rate limit per key/user):

| Method & Path | Required Scope | Request / Behavior | Response | File |
|---|---|---|---|---|
| `GET /api/v1/api-keys` | `keys:read` (Session `admin` ONLY) | Lists org keys (masked `key_hint`) | `200` `{ api_keys }` | `v1/api-keys/route.ts` |
| `POST /api/v1/api-keys` | `keys:write` (Session `admin` ONLY) | JSON `{ name?, scopes? }` -> creates `nx_live_<8hex>_<secret>` + `AuditLog` | `201` `{ api_key: { ..., api_key: "<shown_once>" }, warning }` | `v1/api-keys/route.ts` |
| `DELETE /api/v1/api-keys/[id]` | `keys:write` (Session `admin` ONLY) | Sets `status = 'revoked'` + `AuditLog` | `200` `{ ok: true, id, status: "revoked" }` | `v1/api-keys/[id]/route.ts` |
| `GET /api/v1/templates` | `templates:read` | Lists all org templates | `200` `{ templates }` | `v1/templates/route.ts` |
| `POST /api/v1/templates` | `templates:write` (and `admin` if session) | Creates draft template | `201` `{ template }` | `v1/templates/route.ts` |
| `POST /api/v1/extractions` | `extract:write` | Multipart `file`, required **published** `template_id` (`409` if draft), optional `selected_fields`, SSRF-validated `webhook_url`, optional `Prefer: wait=1..30` | `202` or `200` full serialized extraction | `v1/extractions/route.ts` |
| `GET /api/v1/extractions` | `extract:read` | Cursor pagination `?cursor=&limit=&status=` | `200` `{ extractions, next_cursor }` | `v1/extractions/route.ts` |
| `GET /api/v1/extractions/[id]` | `extract:read` | Fetches org-scoped job (`serializeExtraction`) | `200` extraction JSON or `404` | `v1/extractions/[id]/route.ts` |
| `POST /api/v1/extractions/[id]/confirm-fields` | `extract:write` | JSON `{ selected_fields[], custom_fields? }` on `awaiting_selection` | `202` serialized job | `v1/extractions/[id]/confirm-fields/route.ts` |
| `GET /api/v1/extractions/[id]/export` | `extract:read` | `?format=json\|csv\|xlsx\|docx\|doc` | Attachment download (sanitized filename) | `v1/extractions/[id]/export/route.ts` |
| `GET /api/v1/templates/[id]` | `templates:read` | Org-scoped template by id | `200` `{ template }` | `v1/templates/[id]/route.ts` |
| `GET /api/v1/workflows` | `workflows:read` | Lists (seeds) builtin workflows | `200` `{ workflows }` | `v1/workflows/route.ts` |
| `GET\|POST /api/v1/workflows/runs` | `workflows:read` / `workflows:write` | List or start run on existing job | `200` / `201` | `v1/workflows/runs/route.ts` |
| `GET\|POST /api/v1/workflows/runs/[id]` | `workflows:read` / `write` | Fetch or sync run from job | `200` | `v1/workflows/runs/[id]/route.ts` |
| `GET /api/v1/metrics` | `metrics:read` OR `usage:read` | Estimated AI cost/perf window | `200` (estimates only) | `v1/metrics/route.ts` |
| `GET /api/v1/webhooks` | `webhooks:read` OR `webhooks:write` (`admin` if session) | Lists org webhooks (`has_secret` bool, never exposes secret) | `200` `{ webhooks }` | `v1/webhooks/route.ts` |
| `POST /api/v1/webhooks` | `webhooks:write` (`admin` if session) | JSON `{ url, events?, secret? }` (SSRF-validated URL & DNS) | `201` `{ webhook: { ..., secret }, warning }` | `v1/webhooks/route.ts` |
| `PATCH /api/v1/webhooks/[id]` | `webhooks:write` | Enable/disable / update events | `200` `{ webhook }` | `v1/webhooks/[id]/route.ts` |
| `DELETE /api/v1/webhooks/[id]` | `webhooks:write` (`admin` if session) | Hard deletes org webhook | `200` `{ ok: true }` | `v1/webhooks/[id]/route.ts` |
| `GET /api/v1/webhooks/deliveries` | `webhooks:read` OR `write` | Delivery history + cursor | `200` `{ deliveries, next_cursor }` | `v1/webhooks/deliveries/route.ts` |
| `POST /api/v1/webhooks/deliveries/[id]/retry` | `webhooks:write` | Manual retry | `200` | `v1/webhooks/deliveries/[id]/retry/route.ts` |
| `GET /api/v1/usage` | `usage:read` | `?from=&to=&group_by=template` | `200` `{ usage: ..., group_by: "template" }` | `v1/usage/route.ts` |
| `GET\|PATCH /api/org/members` | `org:members` / `usage:read` | List / update roles | `200` | `org/members/route.ts` |
| `GET\|POST /api/org/invites` | `org:members` | Invite lifecycle | `200`/`201` | `org/invites/route.ts` |
| `POST /api/org/invites/accept` | Session | Accept invite token | `200` | `org/invites/accept/route.ts` |
| `GET\|POST /api/org/switch` | Session | List/set active org cookie | `200` | `org/switch/route.ts` |
| `GET\|PATCH /api/org/settings` | `org:settings` / `usage:read` | Retention days | `200` | `org/settings/route.ts` |
| `POST /api/jobs/[id]/forget` | Session (`jobs.write`) | Soft-delete document content | `200` | `jobs/[id]/forget/route.ts` |

See also `PHASE6_DEVELOPER_API.md`.

---

## 7. Internal & Worker HTTP Endpoints

| Service | Method & Path | Auth | Purpose | File |
|---|---|---|---|---|
| **Web** | `POST /api/internal/job-events` | `X-Internal-Secret` (`INTERNAL_JOB_EVENT_SECRET`) | Writes `UsageLedger`, calls `consumePages`, sets `retentionUntil`, sends SSRF-safe webhooks | `api/internal/job-events/route.ts` |
| **Web** | `POST /api/internal/ops` | `X-Internal-Secret` (`INTERNAL_JOB_EVENT_SECRET`) | Actions: `sweep`, `retention`, `webhooks`, `reconcile`, `overview` | `api/internal/ops/route.ts` |
| **Web** | `GET /api/internal/ops` | `X-Internal-Secret` header only (`?secret=` rejected `400`) | Sweep + retention + webhook drain + reconcile dry-run + overview | `api/internal/ops/route.ts` |
| **Worker** | `GET /health` | None | Returns `{ ok, service, phase, gemini, database }` (`upload_dir` removed) | `apps/worker/app/main.py` |
| **Worker** | `POST /jobs/{job_id}/process` | `X-Internal-Secret` (`INTERNAL_JOB_EVENT_SECRET`; `503`/`401`) | Enqueues `_run_parse_job` or `_run_extract_job` in FastAPI `BackgroundTasks` | `apps/worker/app/main.py` |
| **Worker** | `GET /` | None | Returns `{ product: "Nunexa", phase: "P6" }` | `apps/worker/app/main.py` |
