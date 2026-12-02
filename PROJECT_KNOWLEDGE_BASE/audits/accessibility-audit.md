# Accessibility & Responsive UI Audit (`audits/accessibility-audit.md`)

> **Standard:** WCAG 2.1 Level AA & modern responsive enterprise SaaS standards.  
> **Scope:** `apps/web/src/app/{layout,globals,page}.*`, `apps/web/src/frontend/*.tsx`, `tailwind.config.ts`, `site/{index.html,styles.css}`.

---

## 1. WCAG 2.1 AA Compliance Issues (Verified)

| Severity | Criterion | Location | Issue & Evidence | Recommended Fix |
|---|---|---|---|---|
| **High** | **1.4.3 Contrast (Minimum)** | `tailwind.config.ts:13`, `page.tsx`, `extract-panel.tsx`, `settings-panel.tsx` | `text-gold` (`#8d6a32`) on `bg-paper` (`#f3eee6`) yields ~**4.0:1** contrast; `text-ink/45` and `text-ink/50` (`rgba(22,19,15,0.45..0.50)`) on `#fffdf8` yield ~**3.3–3.8:1**. Fails 4.5:1 threshold for `11px`–`14px` body & microcopy labels! | Darken accent gold for text (`#705222` → ≥ 5.2:1 on `#f3eee6`) and raise muted ink opacity from `/45`/`/50` to at least `/65`–`/70` (`#5a544d`). |
| **High** | **4.1.2 Name, Role, Value & Focus Management** | `apps/web/src/app/page.tsx:271-334` (`AuthDialog`) | Modal backdrop `<div>` has `onClick={onClose}` with no `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, `Escape` key dismissal, initial focus placement, or focus trap. | Convert to semantic dialog (`role="dialog"`, `aria-modal="true"`, `Escape` handler, focus trap, return focus on close). |
| **Medium** | **2.1.1 Keyboard Navigation** | `extract-panel.tsx:267-280`, `483-496` | Drag-and-drop dropzone works via separate buttons, good, **however** custom field input lacks `Enter`-key submission (`onKeyDown`), and native `confirm()` dialogs (`templates-panel.tsx:123`, `settings-panel.tsx:105`) disrupt screen-reader context. | Handle `Enter` in custom field input (`e.preventDefault(); addCustom()`), replace `window.confirm` with accessible confirmation dialogs. |
| **Medium** | **4.1.3 Status Messages** | `extract-panel.tsx:365-374, 444` | Job polling updates (`queued` -> `classifying` -> `awaiting_selection` -> `completed`) and error messages lack `aria-live="polite"` / `role="alert"`. | Add `aria-live="polite"` around status indicators and `role="alert"` on error banners. |
| **Medium** | **1.3.1 Info & Relationships** | `templates-panel.tsx:293-313`, `page.tsx:34-42` | Nav tab controls use plain `<button>` without `aria-current="page"` or `role="tablist"`/`aria-selected` (note: static `site/index.html:27` actually DID include `aria-current="page"`, whereas Next.js `NavButton` omitted it!). Template field inputs lack `<label>` / `aria-label` attributes (`field_name`, `type`). | Add `aria-current="page"` (or `role="tab"`), add `aria-label` to dynamically added schema field inputs. |
| **Low** | **2.4.7 Focus Visible** | `page.tsx:362`, `extract-panel.tsx:488` | `<input>` fields use `outline-none focus:border-gold` without a distinct visible focus ring, and pill buttons rely on default browser outline. | Add `focus-visible:ring-2 focus-visible:ring-gold focus-visible:ring-offset-2` across all interactive controls. |

---

## 2. Responsive Layout Audit (Desktop, Laptop, Tablet, Mobile)

| Viewport | Observed Behavior | Issues Found |
|---|---|---|
| **Desktop (`1280px+`) & Laptop (`1024px`)** | `max-w-6xl` container (`page.tsx:29`) with 3-column Studio tool cards and 2-column Business Hero grid renders cleanly. | Business Desk vertically stacks Hero + Schemas + 6 Settings cards into an overly long page with no sub-navigation or jump anchor. |
| **Tablet (`768px`)** | `sm:grid-cols-2` (`extract-panel.tsx:247`) and `md:grid-cols-[220px_1fr]` (`templates-panel.tsx:210`) adapt appropriately. | `md:grid-cols-[220px_1fr]` places a fixed `220px` sidebar next to 4-column field rows (`sm:grid-cols-[1fr_100px_auto_auto]` at `line 290`), making field inputs cramped around `768px–850px`. |
| **Mobile (`320px–480px`)** | Header hides center pills and switches to horizontal mobile nav (`page.tsx:70-80`); `cameraRef` supports mobile capture (`capture="environment"`). | 1. `settings-panel.tsx:334`: webhook URL input has `min-w-[280px]` inside flex container, risking slight horizontal clipping on `320px` devices.<br>2. `templates-panel.tsx:290`: field rows stack `1fr` nicely below `640px`, but typing loses focus due to bad React key.<br>3. Touch targets on small inline text buttons (`Revoke`, `Delete`, `Remove`, `Add field` at `text-xs`) are below `44×44px` recommended touch target height. |
