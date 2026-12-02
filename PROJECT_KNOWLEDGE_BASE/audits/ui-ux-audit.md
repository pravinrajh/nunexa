# Nunexa — Complete UI/UX Audit & Design Intelligence Report

> **Date:** 2026-12-02  
> **Scope:** Discovery and analysis only — **no application source changes**.  
> **Evidence standard:** Claims are labelled **[Code]**, **[Browser]**, **[Docs]**, or **[Inferred]**. Speculative claims about uninspected signed-in states are avoided.

---

## 0. Method & inspection coverage

### Documents reviewed [Docs]

- `00_START_HERE.md`, `12_UI_UX_DESIGN_SYSTEM.md`, `PHASE_5_PRODUCT_EXPERIENCE.md`, `PHASE6_COMPLETION_REPORT.md`
- `18_KNOWN_ISSUES_AND_TECHNICAL_DEBT.md`, `19_IMPROVEMENT_RECOMMENDATIONS.md`, `20_PRODUCT_ROADMAP.md`
- `07_USER_ROLES_AND_PERMISSIONS.md`, `audits/accessibility-audit.md` (partially stale vs Phase 5)
- External pattern research: Linear “workbench” AI UX, human-in-the-loop AI patterns, document-intelligence review queues

### Frontend surfaces inspected in source [Code]

| Surface | Primary files |
|---|---|
| Shell / IA / auth | `apps/web/src/app/page.tsx`, `layout.tsx`, `globals.css`, `tailwind.config.ts` |
| Shared UI primitives | `apps/web/src/frontend/ui.tsx` |
| B2C Studio + Shelf | `apps/web/src/frontend/extract-panel.tsx` (~1380 lines) |
| Schema editor | `apps/web/src/frontend/templates-panel.tsx` |
| Billing / keys / webhooks / usage / docs | `apps/web/src/frontend/settings-panel.tsx` |
| Document Memory | `apps/web/src/frontend/document-memory-panel.tsx` |
| Marketing mirror | `site/index.html`, `site/styles.css` |

**Application routes:** Single App Router page `/` with hash IA (`#studio`, `#documents`, `#business/{tab}`). No other Next.js pages for product UI.

### Browser inspection [Browser]

Ran local `next dev` on `127.0.0.1:3456` (guest / signed-out only).

| Viewport | Result |
|---|---|
| ~default / 1440×900 | Studio hero + tool grid + dropzone; Business gate |
| 768×1024 | Studio readable; pill nav still desktop-style; 2-col tool cards |
| 390×844 | Sticky brand + Sign in; **second** horizontal nav strip; tool cards stack; upload **below the fold** |
| Auth dialog @ 390 | Modal usable; backdrop + “Welcome back”; focus lands on Email |

**Not browser-inspected (signed-in only):** Document Shelf with data, WorkSheet results/corrections, Schema editor, Billing checkout UI, Keys/Webhooks, Usage tables, Document Memory list, onboarding tips. Those are audited from **source only**.

### Backend vs UI gap [Code]

Phase 6 added org members/invites/switch, workflows, metrics, webhook deliveries — **no corresponding product UI** in `apps/web/src/frontend/*`.

---

## 1. Product experience map (verified)

### Information architecture [Code]

```
Header: Brand | Studio · Documents · Business | Sign in / email · Sign out
  #studio     → StudioHero (+ OnboardingTips if signed-in) + ExtractPanel(view=studio)
  #documents  → Gate (guest) | ExtractPanel(view=library)
  #business/* → Gate (guest) | BusinessDesk tabs:
                  overview | schemas | memory | keys | billing | usage | docs
```

Hash deep-links work; `aria-current` on primary nav; Business uses `role="tablist"`.

### B2C journey [Code]

1. Guest lands Studio without login wall.  
2. Tool cards set preferred template `document_type` (ISS-15 fixed).  
3. Upload / camera → poll job → `awaiting_selection` → field checkboxes + custom fields → extract → editable results + exports.  
4. Cancel on cancelable states; corrections API; LiveRegion for status.  
5. Free quota note; upgrade nudges to Business → Billing.  
6. Documents shelf: search + status filter (client-side); card grid shelf.

### B2B journey [Code]

1. Dark Business hero + numbered onboarding steps.  
2. Tabbed desk (Phase 5).  
3. Schemas: list + editor, publish lock, clone-to-draft, JSON preview.  
4. Memory read-only.  
5. Keys/webhooks (empty URL — no fake webhook.site).  
6. Billing: plans, credit lots, Razorpay.  
7. Usage table + API docs curl.

**Missing UI for Phase 6:** team invites, org switcher, workflows, AI cost metrics, webhook delivery history.

---

## 2. Visual design audit

### A. Visual identity [Code + Browser]

| Token | Value | Role |
|---|---|---|
| `paper` | `#f3eee6` | Page background + radial gold wash |
| `card` | `#fffdf8` | Surfaces |
| `ink` | `#16130f` | Text, primary dark CTAs |
| `gold` | `#8d6a32` | Kickers, primary upload CTA, accents |
| `pine` | `#1e3d36` | Hover on ink buttons |
| Accent tint | `#e7d3ae` | Selection / high confidence |
| Shadow | `sheet` soft elevation | Cards |
| Type | Fraunces (display) + Outfit (sans) | Editorial |

**Overall character [Browser + Code]:** Distinctive editorial “warm paper” SaaS — **not** generic purple-gradient AI. Feels intentional and brandable. Risks: (1) overlaps a common “cream + serif + bronze” AI landing pattern; (2) large radii (`rounded-3xl` / `28px` / `32px`) everywhere softens enterprise seriousness; (3) gold microcopy contrast is weak on paper.

| Dimension | Verdict | Why |
|---|---|---|
| Premium vs generic | **Mostly premium, slightly unfinished** | Strong type + copy; sparse design system; settings still form-heavy |
| Modern vs outdated | **Modern editorial** | Current fonts/tokens; limited motion language |
| Calm vs noisy | **Calm on gates; busy on Studio** | Six tool cards + hero before dropzone |
| Professional vs amateur | **Professional voice, uneven craft** | Copy excellent; denser B2B tables feel bolted on |
| Consistent vs fragmented | **Mostly consistent visual language; fragmented components** | Shared tokens, but buttons/inputs re-declared ad hoc |
| Trustworthy vs unfinished | **Trustworthy guest path; unfinished org admin** | Phase 6 APIs without UI |

### B. Design system consistency [Code]

**Strengths**

- Shared `focusRing`, `EmptyState`, `StatusBadge`, `SectionCard`, `LiveRegion` in `ui.tsx`.
- Coherent radius language and warm palette across app + `site/`.

**Fragmentation**

| Issue | Evidence |
|---|---|
| No Button / Input / Modal primitives | Repeated `rounded-full bg-ink…` / `rounded-2xl border…` across files |
| Radius scatter | `rounded-xl`, `2xl`, `3xl`, `[24px]`, `[28px]`, `[32px]`, `full` without token scale |
| Status colours escape brand | Tailwind `emerald` / `amber` / `red` for badges vs ink/gold/pine brand |
| Loading inconsistency | Plain text “Loading…” / “Opening Nunexa…” — no skeletons |
| Destructive confirm | Native `window.confirm` in templates delete + key revoke / cancel subscription |
| Settings vs Studio density | Studio airy cards; Settings dense lists/tables without shared Table component |

### C. Layout & composition [Code + Browser]

- Content width `max-w-6xl` — fine for marketing/studio; tight for enterprise tables.  
- Studio first viewport: hero + **six** tool cards push the dropzone below fold on mobile **[Browser 390]**.  
- Business overview: hero still large after Phase 5 tabs — good structure, heavy chrome.  
- WorkSheet is a single vertical column: markdown preview (`max-h-48`) then fields — **not** a split document/results workbench **[Code]**.  
- Document shelf: 2-col card grid — friendly, weak for large libraries (no table density, sort, bulk, pagination) **[Code]**.

---

## 3. UX & interaction quality

### Navigation [Code + Browser]

| Finding | Severity |
|---|---|
| Three-surface IA is clear | Strength |
| Hash routing deep-linkable | Strength |
| Mobile doubles nav (header + scroll strip) consuming vertical space | High |
| Business tabs (7) horizontal scroll — discoverable but crowded | Medium |
| No org switcher / team UI despite Phase 6 APIs | High (product gap) |
| Guest Documents/Business gates are clear | Strength |

### Interactions [Code]

| Area | Assessment |
|---|---|
| Upload DnD + file/camera | Solid; busy disables; same-file reselect cleared |
| Tool cards | Now map to templates; still **look** like primary product modes while dropzone is the true primary |
| Field selection | Checkbox grid + Enter-to-add custom — good |
| Results editing | Inline correct + dirty banner — strong HITL |
| Export | Format pills — clear |
| Progress | Step labels + status text; no determinate progress / stage timeline UI |
| Toasts | Absent — success via inline notice / emerald text |
| Search/filter (shelf) | Present client-side; no server pagination |
| Schema editor | Functional; field rows dense; regex rules advanced for non-dev admins |

### Feedback & system states [Code]

| State | Present? | Notes |
|---|---|---|
| Session loading | Yes | Minimal text only |
| History loading | Yes | Text, not skeleton |
| Job polling | Yes | LiveRegion + stage string |
| Errors | Yes | `role="alert"` in several places |
| Empty states | Yes | Shared `EmptyState` |
| Upload progress % | No | Binary busy |
| Skeleton / shimmer | No | |
| Network offline | Weak | Generic catch messages |
| Retry after history fail | Yes | |

### Workflow efficiency [Code]

1. **Tool card tax:** Selecting document type before upload adds cognitive load; for many users, drop-first + classify is enough (classification already exists server-side).  
2. **No side-by-side review:** Users must scroll between OCR preview and fields — hurts verification.  
3. **Quota → Billing:** Text link only; no in-context purchase sheet.  
4. **Schema publish:** Clear lock model — preserve.  
5. **API secrets:** One-time reveal in amber `<pre>` — functionally ok, visually alarming vs polished secret vault UX.

---

## 4. Surface-by-surface evaluation

### B2C Studio [Code + Browser]

**Strengths:** Memorable hero copy; guest friction low; India-first document types; camera path; corrections + validation callouts.

**Problems:**

1. Primary action (upload) competes with six large type cards.  
2. Not a modern AI **workbench** — sequential vertical stack.  
3. Preview is truncated markdown, not page image with field anchoring.  
4. Processing feedback is understated for an AI product.

**Split workspace recommendation:** Yes for **review** (awaiting_selection + completed), not necessarily for empty upload. Empty state can stay centered dropzone; once a job exists, switch to `Document | Fields/Results` split. This matches Linear’s “workbench” principle and document-AI review patterns without forcing chat UX.

### Document Shelf [Code]

Card grid + filters is pleasant for &lt;50 docs. Missing: table mode, sort, bulk export/delete, server pagination, richer metadata (doc type, confidence summary). Detail opens WorkSheet **below** the list — long scroll on mobile.

### Business Desk [Code]

Phase 5 tabs fixed the “endless scroll” problem. Remaining: overview still explanatory rather than operational (no live usage KPI strip); no team/admin; no workflows; billing and keys feel like admin utilities, not a polished control plane.

### Schema Editor [Code]

Usable master–detail. Preserve publish immutability. Improve: field type picker UX, required toggles as switches, drag-reorder fields, friendlier rules UI (hide regex behind “Advanced”), live sample mapping preview beside form.

---

## 5. Responsive design

### Browser-tested

| Width | Observations |
|---|---|
| 1440 | Comfortable; tool grid 3-col; dropzone visible after short scroll |
| 768 | 2-col tools; nav pill remains; usable |
| 390 | Brand + Sign in sticky; **duplicate** nav row; tools stack; **Choose file below fold**; hero partially fights sticky header |

### Code-only risks (not re-measured in browser)

- Schema `md:grid-cols-[240px_1fr]` may feel tight mid-tablet.  
- Settings tables rely on `overflow-x-auto` — acceptable.  
- `sm:min-w-[280px]` on webhook input — mitigated by `min-w-0 w-full` but still awkward in flex rows.

---

## 6. Accessibility (WCAG 2.2 AA practical)

> Note: Older `audits/accessibility-audit.md` is **partially stale**. Phase 5 added dialog roles, Escape, focusRing, LiveRegion, Enter-to-add, `aria-current`.

| Severity | Issue | Evidence |
|---|---|---|
| **High** | Gold text on paper ~4.0:1 for small kickers | `text-gold` on `#f3eee6` |
| **High** | Muted `text-ink/45`–`/50` often &lt;4.5:1 | Step labels, hints |
| **Medium** | AuthDialog: Escape + initial focus yes; **no focus trap / restore** | `page.tsx` AuthDialog |
| **Medium** | `window.confirm` for delete/revoke | templates / settings |
| **Medium** | Touch targets on tiny chip remove (×) / text-xs actions | extract-panel chips |
| **Low** | Icon-less UI — fewer unlabeled icons (good), but progress lacks non-color cues beyond text | |
| **Strength** | `prefers-reduced-motion` global | `globals.css` |
| **Strength** | LiveRegion + many alerts | extract-panel / ui |

---

## 7. Design directions (strategic)

### Direction A — Premium AI Workspace

Calm stone/ink surfaces, restrained accent, excellent whitespace, subtle motion, split workbench.  
**Pros:** International SaaS credibility. **Cons:** Risks losing Nunexa’s warm editorial distinctiveness.  
**Fit:** Studio review; less expressive marketing.

### Direction B — Modern Enterprise SaaS

Structured nav (sidebar), denser tables, KPI overview, consistent forms.  
**Pros:** B2B buyers. **Cons:** Can feel heavy for B2C guest path.  
**Fit:** Business Desk, billing, keys, usage.

### Direction C — Distinctive Product-Led SaaS

Lean into Fraunces + memorable empty/upload moments, stronger brand colour character, delightful micro-interactions.  
**Pros:** Differentiated. **Cons:** Cream+gold+serif is a crowded aesthetic; must avoid cliché.  
**Fit:** Marketing + Studio empty state.

### Recommendation: **Hybrid A + B with C DNA** (“Editorial AI Workbench”)

1. **Preserve** Fraunces/Outfit and ink/pine as brand spine.  
2. **Evolve** paper away from pure cream toward a cooler stone or faint pine wash; treat gold as **accent**, not body text.  
3. **Studio** → Direction A workbench (split review).  
4. **Business** → Direction B density (sidebar or sticky subnav + KPI overview).  
5. Keep product-led personality in empty states and upload — not in chrome clutter.

---

## 8. Motion & micro-interactions

**Present [Code]:** Hover lift on tool cards (`hover:-translate-y-0.5`); transitions on borders; reduced-motion kill-switch.

**Missing:** Modal enter/exit; tab indicator motion; skeleton fades; upload progress animation; staged extraction timeline; success check animation on save corrections.

**Guidelines for redesign:** 150–220ms ease; prefer opacity/transform; respect reduced motion; never block interaction with ornamental animation.

---

## 9. Competitive principles (external — not Nunexa)

From Linear / HITL AI / document intelligence patterns:

1. **Workbench over chat** — structure AI inside the task UI.  
2. **Confidence-first review** — surface low-confidence fields first.  
3. **Inline edit + undo** — Nunexa already partially does this.  
4. **Few purposeful dashboards** — Business overview should be glanceable ops, not essay + six tiles.

Do **not** copy Linear/Stripe branding.

---

## 10. Prioritised improvement matrix

| Page/component | Current problem | Evidence | User impact | Proposed improvement | Priority | Effort |
|---|---|---|---|---|---|---|
| Studio tool grid | Six large cards bury upload | [Browser] 390; `extract-panel.tsx` TOOLS grid | Guests don’t see CTA without scroll | Collapse to compact segmented control or chips; elevate dropzone | **Critical** | Medium |
| Studio WorkSheet | No split preview/fields | [Code] vertical SectionCard | Hard to verify OCR vs values | Split pane review layout ≥1024px | **Critical** | Large |
| Mobile nav | Double nav consumes space | [Browser] 390 | Less content above fold | Single sticky nav; overflow menu | **High** | Small |
| Gold / muted text | Contrast fails AA | [Code] tokens + a11y math | Hard to read kickers/hints | Darken gold for text; raise muted ink ≥/65 | **High** | Small |
| AuthDialog | No focus trap | [Code] page.tsx | Keyboard/SR leakage | Focus trap + restore | **High** | Medium |
| Destructive actions | `window.confirm` | [Code] templates/settings | Inaccessible / jarring | In-app confirm dialog | **High** | Medium |
| Document Shelf | Cards only; no bulk/sort/pagination | [Code] DocumentShelf + Library | Fails at scale | Table+card toggle; server pagination | **High** | Large |
| Business Overview | Marketing, not ops | [Code] BusinessDesk overview | Admins lack glanceable health | KPI strip: pages left, jobs 24h, failed webhooks | **High** | Medium |
| Phase 6 APIs | No UI for teams/workflows/metrics | [Code] frontend vs API | Features invisible | Org members + workflows + metrics panels | **High** | Large |
| Processing feedback | Text-only busy | [Code] poll loop | Anxiety during AI wait | Stage timeline + indeterminate progress | **Medium** | Medium |
| Quota → paywall | Text nudge only | [Code] QuotaNote / errors | Drop-off at limit | Inline upgrade sheet | **Medium** | Medium |
| Schema field editor | Dense; regex advanced | [Code] templates-panel | Non-dev admins struggle | Guided field builder + Advanced collapse | **Medium** | Large |
| Loading states | No skeletons | [Code] throughout | Feels unfinished | Shared Skeleton primitives | **Medium** | Medium |
| Settings forms | Ad-hoc cards | [Code] settings-panel | Inconsistent craft | Form/Table/SecretReveal components | **Medium** | Medium |
| Marketing site vs app | Parallel CSS | [Code] site/styles.css | Drift risk | Shared token package | **Low** | Medium |
| Motion | Minimal | [Code] | Less polish | Tokenised micro-interactions | **Low** | Small |

---

## 11. Strengths worth preserving

1. **Brand voice** — plain, India-first, non-jargony copy.  
2. **Fraunces + Outfit** pairing — distinctive when colour system is refined.  
3. **Guest → value** path without login wall.  
4. **Publish-lock schema model** — clear mental model for integrators.  
5. **HITL corrections** with original snapshot — trust-building.  
6. **Phase 5 IA** (Business tabs, EmptyState, focus rings, LiveRegion).  
7. **Reduced-motion** respect.

---

## 12. Pages / components not fully inspectable

| Item | Reason |
|---|---|
| Signed-in Studio with live job | No test credentials / DB session in browser run |
| Document Shelf populated | Guest gate |
| Schema editor live | Requires auth |
| Billing / Razorpay UI | Requires auth |
| Keys / webhook management | Requires auth |
| Document Memory rows | Requires auth |
| Workflow / org admin UI | **Does not exist** in frontend |

---

## 13. Summary verdict

Nunexa already has a **recognisable editorial product identity** and a coherent B2C story. After six engineering phases, the UI is the binding constraint for a premium international launch: the Studio is still a **marketing-style vertical flow**, not an AI verification workbench; Business is tabbed but not yet an enterprise control plane; Phase 6 platform capabilities are invisible; accessibility contrast and mobile first-viewport hierarchy need immediate attention.

**Recommended design direction:** Editorial AI Workbench (Hybrid A+B with C DNA) — see companion blueprint.

---

## Related

- Redesign blueprint: [`ui-ux-redesign-blueprint.md`](./ui-ux-redesign-blueprint.md)  
- Prior a11y notes (verify against Phase 5): [`accessibility-audit.md`](./accessibility-audit.md)
