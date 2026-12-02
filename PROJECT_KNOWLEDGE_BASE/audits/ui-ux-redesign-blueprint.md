# Nunexa — UI/UX Redesign Blueprint

> **Companion to:** [`ui-ux-audit.md`](./ui-ux-audit.md)  
> **Status:** **R0–R1 shipped (2026-12-02)** — tokens, ConfirmDialog/focus trap, Studio chips + dropzone-first + split workbench, Shelf table mode, Business KPI overview. Later phases (R2–R7) remain roadmap.  
> **Constraint:** Preserve product rules (quota, publish lock, guest isolation, extraction lifecycle). Change presentation and interaction only.

---

## 1. Recommended design direction

**Editorial AI Workbench** = Direction A craft + Direction B Business density + Direction C brand DNA.

| Layer | Approach |
|---|---|
| Brand | Keep Fraunces (display) + Outfit (UI). Evolve surfaces away from pure cream cliché. |
| Studio | Calm AI workbench; dropzone-first empty state; split review when a job exists. |
| Business | Enterprise control plane: sticky subnav, KPI overview, dense tables. |
| Motion | Purposeful, short, reduced-motion safe. |

---

## 2. Brand colour system (proposed tokens)

Evolve from current warm paper without discarding ink/pine/gold recognition.

| Token | HEX | Usage |
|---|---|---|
| `--nx-ink` | `#12100E` | Primary text, dark CTAs |
| `--nx-ink-secondary` | `#3F3A34` | Body secondary (≥4.5:1 on canvas) |
| `--nx-ink-muted` | `#5C564E` | Hints/meta (≥4.5:1 on canvas) |
| `--nx-canvas` | `#F7F5F1` | Page background (cooler than `#f3eee6`) |
| `--nx-surface` | `#FFFCFA` | Cards / panels |
| `--nx-surface-raised` | `#FFFFFF` | Modals, popovers |
| `--nx-border` | `#E4DFD6` | Default borders |
| `--nx-border-strong` | `#C9C2B5` | Active/hover borders |
| `--nx-gold` | `#7A5A28` | **Text-safe** accent (kickers) |
| `--nx-gold-soft` | `#E8D7B5` | Chips, selection wash |
| `--nx-pine` | `#1A342E` | Primary hover / success-adjacent brand |
| `--nx-pine-soft` | `#E4EEEA` | Soft success surfaces |
| `--nx-warn` | `#8A5B12` / bg `#F8EFD9` | Validation attention |
| `--nx-danger` | `#8F2F2F` / bg `#F8E8E8` | Errors / destructive |
| `--nx-focus` | `#7A5A28` @ 60% ring | Focus rings on canvas |

**Rule:** Never use gold for ≤14px body text on canvas unless contrast ≥4.5:1. Prefer `--nx-ink-muted` for meta.

---

## 3. Typography

| Role | Family | Size / weight / tracking |
|---|---|---|
| Display XL | Fraunces | 40–56 / 500 / -0.03em (hero) |
| Display L | Fraunces | 28–36 / 500 (section titles) |
| Title M | Outfit | 18–20 / 600 |
| Body | Outfit | 14–16 / 400–500 / 1.5 |
| Label | Outfit | 12–13 / 500 |
| Micro / kicker | Outfit | 11–12 / 500 / 0.16–0.22em uppercase — use `--nx-gold` only if AA passes |
| Code / secret | ui-monospace | 12 / 400 |

**Avoid:** Display sizes for dense table headers; Outfit for long marketing paragraphs only if Fraunces feels too heavy.

---

## 4. Background & surface system

1. **Canvas:** `--nx-canvas` + optional subtle radial pine/gold wash ≤12% opacity (keep atmosphere, reduce cream dominance).  
2. **Surface:** `--nx-surface` + `--nx-border` — default card.  
3. **Raised:** modal/popover white + stronger shadow.  
4. **Inverse:** Business hero / dark CTA bars use `--nx-ink` with `--nx-gold-soft` kickers (already strong — refine, don’t remove).  
5. **Inset wells:** canvas-tinted wells inside cards for previews and code.

---

## 5. Border, shadow, radius, spacing

### Radius scale

| Token | Value | Use |
|---|---|---|
| `r-sm` | 8px | Inputs in dense tables |
| `r-md` | 12px | Buttons (secondary), chips |
| `r-lg` | 16px | Cards (compact) |
| `r-xl` | 20px | Primary panels |
| `r-pill` | 999px | Nav pills, primary CTAs sparingly |

Reduce reliance on 28–32px everywhere — reserve large radii for hero/empty marketing moments.

### Shadow

| Token | Use |
|---|---|
| `shadow-soft` | Resting cards |
| `shadow-lift` | Hover / drag |
| `shadow-modal` | Dialogs |

Avoid multi-layer neon glows.

### Spacing (4px base)

`4, 8, 12, 16, 24, 32, 48, 64` — page padding `20–24` mobile, `32` desktop; section gaps `24–32`.

---

## 6. Button hierarchy

| Variant | Style | When |
|---|---|---|
| Primary | Ink fill, paper text, `r-pill` or `r-md` | One primary action per region |
| Accent | Gold fill (AA white text) | Upload / “start extract” only |
| Secondary | Border + surface | Camera, cancel-ish, secondary |
| Ghost | Text button | Dismiss, tertiary |
| Danger | Outline danger | Cancel job, delete, revoke |
| Disabled | 40% opacity + `aria-disabled` | Busy states |

Min height **40px** desktop, **44px** touch. Icon+label preferred over icon-only.

---

## 7. Form & input design

- Height 40–44px; `r-md`; border `--nx-border`; focus ring `--nx-focus`.  
- Labels above fields (never placeholder-only).  
- Errors: text under field + `aria-describedby`; danger colour.  
- Selects match inputs.  
- Switches for boolean (required field) instead of cramped checkboxes where possible.  
- Secret fields: masked + “Reveal once” pattern with copy button (replace amber raw `<pre>` vault).

---

## 8. Card design

| Type | Spec |
|---|---|
| Panel | Surface, border, `r-xl`, padding 20–24 |
| Interactive tile | Same + hover border-strong; **selected** = ink fill (keep current pattern) |
| Empty | Dashed border + EmptyState composition |
| Compact row card | Shelf items — optional; prefer table for power users |

No cards inside cards. Hero media never as inset collage.

---

## 9. Navigation design

### App shell

```
[Nunexa mark]  Studio | Documents | Business     [Org switcher] [User]
```

- Desktop: single sticky bar; active pill.  
- Mobile: brand + overflow (“Menu”) OR bottom tab bar for Studio / Documents / Business — **not both top strips**.  
- Business: left rail (≥1024) or sticky horizontal tabs with shorter labels.

### Org switcher (Phase 6 ready)

Dropdown of memberships; sets `nunexa_active_org` via existing API — UI only.

---

## 10. Table design

Shared `DataTable`:

- Header Outfit 12/600 muted.  
- Row height 44–48.  
- Sticky header on scroll.  
- Status via `StatusBadge`.  
- Row click opens detail drawer/split.  
- Empty → EmptyState.  
- Mobile: card list fallback automatically.

Use for: Document Shelf (power mode), Usage, Credit lots, Memory, Webhook deliveries (future).

---

## 11. Modal & dialog design

| Kind | Behaviour |
|---|---|
| Auth | Center modal; focus trap; Escape; restore focus; `role="dialog"` (enhance existing) |
| Confirm | Title, consequence, Cancel / Confirm Danger |
| Sheet (mobile) | Bottom sheet for upgrade / filters |
| Secret reveal | Modal with copy + dismiss acknowledgement |

No native `window.confirm`.

---

## 12. Dashboard layout (Business Overview)

Replace essay-first overview with:

1. **KPI strip (one job):** Pages remaining · Free used/limit · Jobs last 7d · Failed jobs · Webhook health.  
2. **Next actions:** Publish schema / Create key / Buy pages.  
3. **Recent activity** table.  
4. Keep short “How API works” collapsed accordion.

Hero can shrink to a slim inverse banner or move to first-run only.

---

## 13. Studio workspace redesign

### Empty state (no active job)

```
[ Compact doc-type chips: GST · Invoice · Receipt · PO · KYC · Camera ]
[ Large dropzone — primary ]
[ Quota note ]
```

Hero copy can stay above but **shorter on mobile** (one line + one sentence).

### Active job — split workbench (≥1024)

```
┌─────────────────────┬──────────────────────────┐
│ Document preview    │ Status + stage timeline  │
│ (markdown → later   │ Fields / results / edits │
│  page images)       │ Validation issues        │
│                     │ Primary CTA              │
└─────────────────────┴──────────────────────────┘
```

&lt;1024: stacked with sticky CTA bar.

### Processing

Stage timeline: Uploaded → Classifying → Reading → Choose fields → Extracting → Ready.  
Indeterminate bar; cancel when allowed.

---

## 14. Document Shelf redesign

| Mode | Default |
|---|---|
| **Cards** | Casual / mobile |
| **Table** | Signed-in desktop default when count &gt; 8 |

Columns: File · Type · Status · Pages · Created · Confidence summary · Actions.  
Filters: status, type, date. Sort. Bulk export (future). Detail in right drawer or route hash `#documents/{id}`.

---

## 15. Business Desk redesign

- Sticky tab rail or sidebar sections: Overview · Schemas · Memory · Automations (workflows) · Developers (keys/webhooks/docs) · Billing · Team.  
- Group Keys + Webhooks + Docs under **Developers**.  
- Team panel wired to Phase 6 invites/members.  
- Metrics panel for estimated AI cost (label clearly as estimate).

---

## 16. Schema Editor redesign

```
┌──────────────┬────────────────────────────┬─────────────────┐
│ Template list│ Field builder              │ Live JSON sample│
│ + New        │ Instructions               │ Publish checklist│
│              │ Advanced: regex rules      │                 │
└──────────────┴────────────────────────────┴─────────────────┘
```

- Field rows: name · type select · required switch · description.  
- Drag reorder (optional phase 2 of UI).  
- Publish checklist: ≥1 field, names valid, confirm lock.  
- Clone-to-draft remains primary path for published edits.

---

## 17. Responsive rules

| Breakpoint | Behaviour |
|---|---|
| ≥1280 | Split Studio; Business sidebar optional |
| 1024–1279 | Split Studio; horizontal Business tabs |
| 768–1023 | Stack Studio; 2-col chips; tables → cards if overflow |
| ≤767 | Single nav pattern; dropzone first; chips wrap; bottom sticky CTA when job active |
| ≤390 | Collapse hero; hide long subcopy behind “About” |

Touch targets ≥44×44. No horizontal page overflow; tables scroll internally.

---

## 18. Motion & interaction guidelines

| Interaction | Motion |
|---|---|
| Button press | Opacity/scale 0.98, 100ms |
| Modal | Fade + 8px rise, 180ms |
| Tab change | Crossfade content 150ms |
| Toast | Slide from top 200ms |
| Skeleton | Soft pulse; disabled if reduced motion |
| Dropzone drag | Border colour + wash |

No continuous parallax, glassmorphism stacks, or decorative particle fields.

---

## 19. Accessibility improvements (must ship with redesign)

1. Fix gold/muted contrast tokens.  
2. Focus trap + restore on all dialogs.  
3. Replace `window.confirm`.  
4. Associate all inputs with visible labels.  
5. Ensure status is not colour-only (badge text).  
6. Skip link to main content.  
7. Keep `prefers-reduced-motion`.  
8. Announce stage changes via existing LiveRegion pattern.

---

## 20. Component-level implementation roadmap

### Phase R0 — Foundations (1–2 weeks)

Design tokens in CSS variables + Tailwind extend; Button, Input, Select, Textarea, Badge, EmptyState (upgrade), Skeleton, Toast, Dialog, ConfirmDialog.

### Phase R1 — Shell & Studio empty (1–2 weeks)

Nav fix (mobile); chip doc-type; elevate dropzone; contrast fixes; AuthDialog trap.

### Phase R2 — Studio workbench (2–3 weeks)

Split layout; stage timeline; sticky CTA; polish corrections/export.

### Phase R3 — Shelf (1–2 weeks)

Table/card toggle; richer metadata; drawer detail; prepare pagination API wiring.

### Phase R4 — Business control plane (2–3 weeks)

KPI overview; Developers grouping; table components for usage/lots; secret reveal UX.

### Phase R5 — Schema editor polish (1–2 weeks)

Three-pane editor; switches; advanced rules collapse.

### Phase R6 — Phase 6 product surfaces (2–3 weeks)

Team/invites; org switcher; workflows list/run status; metrics; webhook delivery history.

### Phase R7 — Motion, a11y QA, visual regression (1 week)

---

## Page-by-page audit snapshot

| Page | Strength | Must fix |
|---|---|---|
| Studio empty | Brand + copy | Hierarchy: upload first |
| Studio active | HITL edits | Split preview; progress UI |
| Documents gate | Clear | — |
| Documents library | Filters/empty | Scale: table, pagination |
| Business gate | Clear | — |
| Business overview | Tabs exist | KPI ops view |
| Schemas | Publish model | Editor UX density |
| Memory | Honest empty | Table density |
| Keys/Webhooks | Functional | Confirm dialogs; secret UX |
| Billing | Authoritative data | Visual hierarchy / upgrade sheet |
| Usage/Docs | Tables + curl | Component consistency |
| Auth modal | Roles/Escape | Focus trap |
| Marketing `site/` | Same DNA | Token sync |

---

## Design tokens (Tailwind mapping sketch)

```ts
// Future tailwind extend (illustrative — not applied)
colors: {
  ink: 'var(--nx-ink)',
  canvas: 'var(--nx-canvas)',
  surface: 'var(--nx-surface)',
  gold: 'var(--nx-gold)',
  pine: 'var(--nx-pine)',
  border: 'var(--nx-border)',
}
```

---

## Reusable component opportunities

`AppShell`, `NavPill`, `OrgSwitcher`, `Button`, `IconButton`, `TextField`, `SelectField`, `Switch`, `ChipGroup`, `Dropzone`, `StageTimeline`, `SplitWorkbench`, `DataTable`, `RowDrawer`, `KpiStat`, `SecretReveal`, `ConfirmDialog`, `ToastProvider`, `EmptyState`, `Skeleton`.

Avoid adding a heavy UI kit early; start with 10–12 primitives in `frontend/ui/`.

---

## High-impact improvements (ship first)

1. Mobile nav consolidation + Studio dropzone-first.  
2. Contrast token fix.  
3. Split review workbench.  
4. ConfirmDialog + focus trap.  
5. Business KPI overview.  
6. Document table mode.

---

## Suggested implementation order

R0 → R1 → R2 → R4 (overview/KPI) → R3 → R5 → R6 → R7.

R1 alone should measurably improve conversion feel without backend changes.

---

## Regression risks

| Risk | Mitigation |
|---|---|
| Hash IA breaks | Keep `#studio` / `#documents` / `#business/*` contracts; extend only |
| ExtractPanel monolith refactors | Extract presentational components; keep hooks/API calls stable |
| Template publish/lock regressions | Preserve API payloads; UI-only |
| Guest cookie flows | Do not change auth gates |
| Billing checkout | Do not restyle Razorpay handler semantics |
| Focus/a11y regressions | Add Playwright a11y smoke in redesign phase |
| Visual token drift vs `site/` | Publish shared CSS variables both consume |

---

## Out of scope for redesign (do not break)

- Quota / CreditLot semantics  
- Template publish immutability  
- Extraction pipeline / AI-EXTRACTION-LOCKED  
- SSRF webhook rules  
- Tenant isolation  

---

## Success criteria (for later redesign phase)

- Guest mobile: primary upload visible without scrolling past a wall of cards.  
- Completed job: preview and fields visible simultaneously on desktop.  
- WCAG AA contrast on kickers and muted text.  
- Zero `window.confirm`.  
- Business overview answers “can we keep extracting this week?” in &lt;5 seconds.  
- Phase 6 team/workflow/metrics reachable in UI.  
- No change to billing or extraction correctness tests.
