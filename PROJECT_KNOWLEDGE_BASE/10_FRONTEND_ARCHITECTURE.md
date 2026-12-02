# 10 — Frontend Architecture

> **Confidence:** High — All frontend TSX/CSS/HTML files (`apps/web/src/app/*`, `apps/web/src/frontend/*`, `site/*`) read and audited.

---

## 1. Routing & Surface Architecture

Nunexa uses a **single-route Next.js App Router SPA** (`apps/web/src/app/page.tsx`) with local React state (`surface: 'studio' | 'documents' | 'business'`) rather than URL sub-routes (`/documents`, `/business`, `/login`).

- **`apps/web/src/app/layout.tsx`**: Server component mounting Google Fonts (`Outfit` -> `--font-sans`, `Fraunces` -> `--font-display`) and `<AuthProvider>` (`SessionProvider` from `next-auth/react`).
- **`apps/web/src/app/page.tsx`** (`'use client'`, 367 lines):
  - Sticky header with brand logo (`Nunexa / Document studio`), 3-tab segmented pill switcher (`Studio`, `Documents`, `Business`) + mobile horizontal strip, and `Sign in` / `Sign out` button.
  - Conditional surfaces:
    - `studio`: `<StudioHero>` + `<ExtractPanel view="studio" />` (accessible to guests & signed-in users).
    - `documents`: `<ExtractPanel view="library" />` if signed in; `<Gate>` prompt otherwise.
    - `business`: `<BusinessDesk>` (dark `bg-ink` step showcase + `<TemplatesPanel />` + `<SettingsPanel />`) if signed in; `<Gate>` prompt otherwise.
  - `<AuthDialog>`: Modal toggle between `signin` and `signup` (`POST /api/auth/signup` then `signIn('credentials', { redirect: false })`).

---

## 2. Client Components & State Management

No external state library (Redux/Zustand/React Query) is used; state lives in component hooks (`useState`, `useEffect`, `useCallback`, `useRef`):

### `ExtractPanel` (`apps/web/src/frontend/extract-panel.tsx`, 627 lines)
- **Responsibilities:** Tool card picker (`TOOLS`: GST invoice, Invoice, Receipt, PO, KYC, Camera scan), drag-and-drop & hidden file/camera `<input>` elements (`capture="environment"`), template dropdown, 1.5s polling loop (`useEffect` while `ACTIVE.has(job.status)`), `WorkSheet` (preview markdown, field checklist + confidence badges, custom field builder, download links), and `DocumentShelf` (history grid).
- **Identified State & Logic Defects:**
  1. **Dead `tool` State (`line 67, 248-265`):** Clicking `GST invoice` / `KYC` / `PO` highlights the card and updates the dropzone heading, **but `onFile()` never passes `tool` to `/api/jobs`** and doesn't match `tool` to seeded templates.
  2. **Stale Pre-Auth State:** `ExtractPanel` runs `loadHistory()` and `loadTemplates()` only on mount (`lines 125-128`). Guests generate two `401` fetches on initial render, and signing in/out via `AuthDialog` does not re-trigger `loadHistory()`/`loadTemplates()` (no `session` dependency or `key={session?.user?.id}`).
  3. **Duplicate File Upload Blocked (`lines 299, 307`):** `<input type="file" onChange={...} />` does not clear `e.target.value = ''`, preventing immediate retry of the same file after an error.
  4. **Silent Typed Custom Field Drop (`lines 483-496`):** Typing in `customInput` without clicking `"Add field"` silently drops the typed string when clicking `"Extract selected fields"`.
  5. **Step Indicator Error State (`line 219`):** `const step = !job ? 1 : job.extracted ? 3 : 2` shows `"Step 2 of 3"` when `job.status === 'failed'`.

### `TemplatesPanel` (`apps/web/src/frontend/templates-panel.tsx`, 345 lines)
- **Responsibilities:** Lists templates (`GET /api/templates?seed=1`), creates draft templates, edits draft field rows (`name`, `type`, `required`), saves drafts, publishes (`POST /api/templates/[id]/publish`), deletes templates (`window.confirm`), and displays read-only T3 regex rules.
- **Identified Component Gaps:**
  1. Cannot edit `instructions` (even though `saveDraft` TS signature includes `instructions`, there is no input field for it), `extraction_rules`, `primary_model`, or `fallback_models`.
  2. Cannot duplicate a locked published template into a new editable v2 draft.
  3. No sample document upload inside `TemplatesPanel` (BRD US-B02).
  4. Uses `key={`${f.name}-${idx}`}` (`line 290`) on editable field inputs, which causes React input focus loss on every keystroke when renaming `f.name`! **(Major React Bug!)**

### `SettingsPanel` (`apps/web/src/frontend/settings-panel.tsx`, 400 lines)
- **Responsibilities:** Parallel fetches (`/api/v1/api-keys`, `/api/v1/webhooks`, `/api/v1/usage`, `/api/billing/status`), plan purchase flow (test auto-confirm OR dynamic injection of Razorpay `checkout.js`), one-time API key & webhook secret reveal banners, usage JSON `<pre>`, and curl snippet.
- **Identified Component Bugs:**
  1. `hookUrl` initializes to literal string `'https://webhook.site/your-uuid'` (`line 28`) instead of empty string + placeholder.
  2. Razorpay `checkout.js` script appended repeatedly on every click (`lines 184-213`), ignores `/api/billing/confirm` failure in `handler`, and sets `busy=false` immediately before user completes modal.
  3. Usage card (`lines 368-373`) dumps raw `JSON.stringify(usage, null, 2)` with raw `template_id`s rather than resolving template names in a readable table.

---

## 3. Static GitHub Pages Mirror (`site/index.html` & `site/styles.css`)

- Deployed via `.github/workflows/pages.yml` on push to `main`.
- Duplicates the exact editorial visual design (`Studio`, `Documents`, `Business`) in static HTML/CSS/JS, replacing upload actions with an informative notice (`#local-note`) explaining that the Node app + Python worker are required for real extraction.
- **Maintenance Risk:** Completely decoupled copy of copywriting, styles, and schema previews—must be manually synced whenever `apps/web` branding or copy changes.
