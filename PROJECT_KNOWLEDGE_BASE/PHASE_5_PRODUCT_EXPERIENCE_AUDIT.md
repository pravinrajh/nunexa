# Phase 5 — Product Experience Audit

> **Date:** 2026-12-02  
> **Scope:** `apps/web` product UI + related APIs (read-verified against source)  
> **Constraint:** Preserve Phase A security, Phase 2 infra, Phase 3 billing semantics, Phase 4 extraction behaviour.

---

## 1. Existing functionality

| Area | Status | Notes |
|---|---|---|
| Single-page shell (`/`) | Exists | Surfaces: Studio / Documents / Business via client state |
| Guest + credentials auth | Exists | NextAuth JWT; guest cookie on first upload |
| Upload → poll → field select → extract → export | Exists | 4 export formats |
| Templates CRUD + publish | Partial | Focus bug ISS-14; limited field editor |
| API keys + webhooks | Exists | One-time secret reveal |
| Billing status / checkout / cancel | Exists | Authoritative `/api/billing/status` |
| Document Memory UI | **Missing** | Worker-only (Phase 4) |
| Team invite / roles UI | **Missing** | Roles enforced on APIs only |
| HITL field correction | **Missing** | Confidence/evidence in JSON unused |
| URL deep-links | **Missing** | No `/login`, `/billing`, etc. |
| Component library | Custom Tailwind | Outfit + Fraunces; warm paper tokens |

---

## 2. Current user journeys

**B2C:** Land Studio → upload/camera → await selection → tick fields → Extract → download → optional Documents shelf.

**B2B:** Sign in → Business → scroll Schemas / Keys / Billing / Usage (one long page).

**Developer:** Create key in Business → copy curl → integrate via `docs/API.md` (repo, not in-app).

---

## 3. UX / usability problems

1. **ISS-14:** Template field inputs remount on every keystroke (`key={\`${f.name}-${idx}\`}`).
2. **ISS-15:** Studio tool cards cosmetic; ExtractPanel stale after login (mount-only fetch).
3. File input not cleared → same-file re-upload fails silently.
4. Custom field typed but not added → dropped on Extract.
5. Failed jobs still show “Step 2 of 3”.
6. Cancel / Retry APIs exist; no UI.
7. Webhook URL defaults to a real-looking `webhook.site` UUID.
8. Usage shown as raw JSON; `credit_lots` fetched but not rendered.
9. Extracted values read-only; `_validation` / `_field_evidence` not surfaced meaningfully.
10. Business Desk is one dense vertical stack (no sub-tabs).

---

## 4. Navigation / IA problems

- No URL sync → cannot deep-link or share “Billing” / “Schemas”.
- Business features undifferentiated for individual vs org power users.
- No progressive disclosure for developer tools.
- Studio “Open Business → Billing” is copy-only.

**Proposed IA (build on existing surfaces; no fake nav):**

| Surface | Sections |
|---|---|
| Studio | New extraction (primary) |
| Documents | History / shelf |
| Business | Tabs: Overview · Schemas · Keys & Webhooks · Billing · Usage · Docs |

Hide Business for guests (already gated). Do not invent Team nav until invite APIs exist.

---

## 5. B2C workflow gaps

- No onboarding checklist.
- No inline correction / review completion.
- History: no search/filter/pagination beyond `take=30`.
- No cancel during processing.
- Tool cards don’t seed document-type / template.

---

## 6. B2B workflow gaps

- No schema JSON preview; no field description; no clone draft.
- No Document Memory browser.
- No team management UI.
- Usage analytics raw; no awaiting-review queue.

---

## 7. Accessibility issues

- AuthDialog: no `role="dialog"`, Escape, focus trap.
- Nav: no `aria-current`.
- Job status: no `aria-live`.
- Gold/muted contrast weak for small text.
- Inputs use `outline-none` without visible focus ring.
- `window.confirm` for destructive actions.

---

## 8. Responsive issues

- Mobile tab strip exists; Business Desk forms (webhooks `min-w-[280px]`) squeeze.
- Tables/lists not card-collapsed on narrow viewports.
- Tiny `text-xs` revoke/delete targets.

---

## 9. Performance UX issues

- 1.5s polling while active (acceptable).
- ExtractPanel refetch gaps after auth.
- Razorpay script now deduped (improved).
- No frontend unit tests → UX regressions undetected.

---

## 10. Recommended implementation order

1. Audit (this doc) ✓  
2. Design system + Business Desk tabs + a11y shell  
3. Fix ISS-14/15 + upload/results/history/cancel (B2C)  
4. Templates schema preview + instructions + clone; Memory read-only panel if API feasible  
5. Keys/docs UX polish (no fake team invites)  
6. Billing lots table + onboarding tips (no financial logic changes)  
7. Responsive + a11y pass  
8. Regression + Phase 5 docs  

**Deferred (blocked / Phase D):** Team invites (no invite API), bbox split-view, batch upload, OpenAPI in-app route as separate app, Document Memory mutation UI without safe admin APIs.
