# Phase 6 — Multi-tenant authorisation

## Roles (existing foundation extended)

| Role | Synonyms | Capabilities |
|---|---|---|
| `admin` | `owner` | Full org control (members, settings, billing, keys, webhooks, templates, jobs, workflows, ops) |
| `member` | — | Create/manage jobs, read templates, run workflows |
| `api` | `developer` | Same job/workflow scopes as member (integrations-focused) |
| `viewer` | — | Read-only jobs, templates, usage, workflows |

Enforcement is **server-side** via:

- `apps/web/src/backend/rbac.ts` — capability matrix
- `apps/web/src/backend/api-auth.ts` — session scope mapping + API key scopes
- `apps/web/src/backend/job-access.ts` — org/guest job isolation

## Organisation switching

- Cookie `nunexa_active_org` selects active membership in the NextAuth session callback.
- `GET/POST /api/org/switch` lists memberships and sets the cookie.

## Members & invites

- `GET/PATCH /api/org/members` — list / change roles (`org:members`)
- `GET/POST /api/org/invites` — create pending invites (token shown once)
- `POST /api/org/invites/accept` — accept with matching signed-in email

## Isolation rules

- All job/template/webhook/workflow/delivery queries filter by `organizationId`.
- Signed download URLs are only minted after `requireAuthorizedJob` / API org scope checks; deleted originals return `410 ORIGINAL_DELETED`.
- Workers preserve org ownership; workflow runs refuse cross-org `job_id`.
