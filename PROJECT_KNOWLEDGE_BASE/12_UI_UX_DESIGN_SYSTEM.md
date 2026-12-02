# 12 — UI / UX Design System Audit

> **Confidence:** High — Evaluated directly from `tailwind.config.ts`, `globals.css`, `layout.tsx`, `page.tsx`, `src/frontend/*.tsx`, and `site/styles.css`.  
> **Update (2026-12-02):** Editorial AI Workbench R0–R1 shipped in `apps/web` (tokens, ConfirmDialog, Studio split workbench, Shelf table). Audit/blueprint: [`audits/ui-ux-audit.md`](./audits/ui-ux-audit.md), [`audits/ui-ux-redesign-blueprint.md`](./audits/ui-ux-redesign-blueprint.md).

---

## 1. Visual Design Tokens (Editorial Warm Paper Aesthetic)

Nunexa uses a refined editorial aesthetic with contrast-safe canvas/ink/gold (`apps/web/tailwind.config.ts`, `globals.css` `--nx-*`):

| Token | Hex / Value | Usage |
|---|---|---|
| `paper` / `--nx-canvas` | `#f7f5f1` | Page canvas |
| `card` / `--nx-surface` | `#fffcfa` | Elevated surfaces (`rounded-xl`, `shadow-soft`) |
| `ink` / `--nx-ink` | `#12100e` | Primary text & CTAs (`ink-secondary` / `ink-muted` for hierarchy) |
| `gold` / `--nx-gold` | `#7a5a28` | Kickers, accents, upload CTA (`gold-soft` wash) |
| `pine` / `--nx-pine` | `#1a342e` | Hover / success-adjacent surfaces |
| `border` | `#e4dfd6` | Default borders (`border-strong` `#c9c2b5`) |
| Typography | `Fraunces` + `Outfit` | Display headings + body |
| Controls | `.nx-btn*`, `.nx-input`, `.nx-kicker` | Shared button/input/kicker utilities |

---

## 2. UX & Usability Evaluation

### Strengths
1. **Low-Friction B2C Entry:** Guests land directly on the Studio dropzone without a login wall (`page.tsx:83-88`) and see a clear 3-step indicator (`1 Drop → 2 Fields → 3 Download`).
2. **Clear Copywriting & Mental Model:** Plain-English messaging ("Drop a document. Keep the fields.", "Remembered layout", "Published version does not change under a live integration") avoids heavy AI/OCR jargon.
3. **Mobile Camera Ready:** Dedicated `<input type="file" capture="environment">` (`extract-panel.tsx:302-308`) for mobile capture.

### Critical UX Friction & Bugs
1. **Deceptive Document Type Cards (`extract-panel.tsx:46-53, 248-265`):** Selecting `"GST invoice"`, `"Purchase order"`, or `"KYC"` highlights the card and updates the dropzone title, **but has zero effect on extraction fields or template selection** (except `"Camera scan"` opening camera input). Users expect clicking "KYC" to select KYC fields/rules!
2. **Overwhelming Single-Page Business Desk (`page.tsx:141-177`):** Stacks Hero + `TemplatesPanel` + 6 stacked sections of `SettingsPanel` (Billing, API Keys, Webhooks, Usage JSON, Curl Snippet) into one ~2500px vertical scroll with no sub-tabs (`Schemas | Keys & Webhooks | Billing | Usage & Docs`).
3. **Developer-Centric Raw JSON in UI (`settings-panel.tsx:368-373`):** Usage by schema displays raw `JSON.stringify(usage, null, 2)` with CUID `template_id`s instead of human-readable template names and formatted currency/page tables.
4. **Placeholder Value Hazard (`settings-panel.tsx:28`):** `hookUrl` pre-fills `'https://webhook.site/your-uuid'` as actual input value rather than placeholder text.
5. **Silent Auth/Session Sync Issues (`extract-panel.tsx:125-128`):** Logging in or out does not refresh quota/history/templates without manually reloading the browser page.
6. **No In-App Error Recovery or Inline Editing:**
   - Extracted values in `WorkSheet` (`extract-panel.tsx:510-523`) are read-only—users cannot correct a misread OCR character before downloading Excel/CSV.
   - No `Cancel` or `Retry` button for failed or stuck jobs, and `step` shows `"Step 2 of 3"` on failed jobs.
   - No search, filter, sort, pagination, or bulk delete in `Documents` shelf.
   - Native `window.confirm()` used for destructive actions (`templates-panel.tsx:123`, `settings-panel.tsx:105`).
7. **Broken Keystroke Focus in Schema Field Editor (`templates-panel.tsx:290`):** Using `key={`${f.name}-${idx}`}` unmounts/remounts the field name `<input>` on every character typed!

---

## 3. Accessibility & Responsive Design Findings

*(Full details in [`audits/accessibility-audit.md`](./audits/accessibility-audit.md).)*

1. **Color Contrast Failures (WCAG 2.1 AA):**
   - `text-gold` (`#8d6a32`) on `bg-paper` (`#f3eee6`) has contrast ratio **~4.0:1** — fails WCAG AA (`4.5:1`) for small `11px`/`12px` text.
   - `text-ink/45` and `text-ink/50` (`rgba(22,19,15,0.45..0.50)`) on `#fffdf8` yields **~3.3–3.8:1** — fails WCAG AA.
2. **Modal Accessibility (`AuthDialog`, `page.tsx:271-334`):** Missing `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, `Escape` key closing, and focus management/trap.
3. **Interactive Semantics:**
   - Custom field `Add field` input lacks Enter-key submit (`extract-panel.tsx:483-491`).
   - Status polling and errors lack `aria-live="polite"` regions.
   - Mobile template grid (`templates-panel.tsx:210`) collapses well (`md:grid-cols-[220px_1fr]`), and mobile nav (`page.tsx:70-80`) works, though `SettingsPanel` webhook input `min-w-[280px]` (`line 334`) and `<pre>` curl blocks require careful testing on `320px` screens.
