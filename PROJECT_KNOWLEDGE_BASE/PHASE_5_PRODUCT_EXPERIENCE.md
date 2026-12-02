# Phase 5 — Product Experience

> **Status:** Implemented 2026-12-02  
> **Audit:** [`PHASE_5_PRODUCT_EXPERIENCE_AUDIT.md`](./PHASE_5_PRODUCT_EXPERIENCE_AUDIT.md)

---

## Final information architecture

Single App Router page `/` with hash deep-links:

| Hash | Surface |
|---|---|
| `#studio` | B2C extraction |
| `#documents` | Document shelf |
| `#business/overview\|schemas\|memory\|keys\|billing\|usage\|docs` | Business desk tabs |

Guests cannot open Documents/Business (unchanged gate). No fake Team nav (invite APIs absent).

---

## Design-system decisions

- Keep custom Tailwind + Outfit/Fraunces + warm paper tokens (no new component library).
- Shared helpers in `apps/web/src/frontend/ui.tsx` (`focusRing`, `EmptyState`, `StatusBadge`, `schemaPreviewSample`).
- `prefers-reduced-motion` respected in `globals.css`.
- Visible `focus-visible` rings on interactive controls.

---

## B2C changes

- Fixed ISS-15: session-keyed remount/refetch; tool cards map to template `document_type`.
- Upload: clear file inputs; Enter-to-add custom fields; cancel via existing cancel API.
- Results: inline corrections → `POST /api/jobs/[id]/corrections` (preserves `_original_extracted`; no Document Memory write).
- History: client search + status filter; clearer failed/canceled step states.
- Dismissible onboarding tips after sign-in.

---

## B2B changes

- Business Desk tabbed IA (Overview / Schemas / Memory / Keys / Billing / Usage / Docs).
- Org name + role shown in desk header.
- Templates: stable field keys (ISS-14), instructions, descriptions, JSON preview, clone-to-draft.
- Document Memory read-only panel via `GET /api/document-memory`.

---

## Developer / billing / onboarding

- Keys & webhooks tab; empty webhook URL (no fake webhook.site default).
- Credit lots table from authoritative billing status.
- Usage table instead of raw JSON.
- API docs tab with host-agnostic curl examples.
- Onboarding tips (local dismiss only — account persistence deferred).

---

## Backend / DB / API

| Change | Type |
|---|---|
| `POST /api/jobs/[id]/corrections` | New (no migration) |
| `GET /api/document-memory` | New read-only |
| Schema / billing / extraction semantics | **Unchanged** |

---

## Tests (executed)

| Suite | Result |
|---|---|
| `apps/web npm test` | **72/72** (+6 Phase 5 source contracts) |
| `tsc --noEmit` / `npm run lint` | PASS |
| Worker unittest | **37/37** |
| `smoke_p3_rules.py` / `golden_metrics.py` | PASS |

Browser E2E / Playwright: **not executed** (framework not present). Responsive/a11y verified via source contracts + manual structure (dialog, aria-current, mobile tab strip).

---

## Known limitations / deferred

- Team invite UI (no invite API).
- Full focus-trap in AuthDialog (Escape + initial focus only).
- Server-side history pagination/search.
- Bounding-box split review.
- Batch upload.
- Account-persisted onboarding flag.
- Live visual regression screenshots.
