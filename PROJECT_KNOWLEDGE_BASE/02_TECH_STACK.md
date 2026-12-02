# 02 — Technology Stack Audit

> **Confidence:** High — Verified from `package.json`, `apps/web/package.json`, `package-lock.json`, `apps/web/package-lock.json`, `apps/worker/requirements.txt`, `apps/worker/.python-version`, `docker-compose.yml`, and `netlify.toml`.

---

## 1. Frontend Stack (`apps/web`)

| Technology | Declared (`package.json`) | Lockfile Resolved | Purpose |
|---|---|---|---|
| **Next.js** | `15.1.0` | `15.1.0` | Full-stack React framework (App Router, SSR/CSR shell, API routes) |
| **React / React-DOM** | `^19.0.0` | `19.3.1` | UI rendering (`'use client'` panels in `src/frontend/` & `src/app/page.tsx`) |
| **TypeScript** | `^5` | — | Type checking (`strict: true`, `@/*` -> `./src/*`) |
| **Tailwind CSS** | `^3.4.1` | `3.4.19` | Utility styling + custom design tokens (`ink`, `paper`, `card`, `gold`, `pine`) |
| **PostCSS** | `^8` | — | CSS pipeline (`apps/web/postcss.config.mjs`) |
| **NextAuth (client)** | `^4.24.15` | `4.24.15` | `SessionProvider`, `useSession`, `signIn`, `signOut` (`auth-provider.tsx`) |
| **Google Fonts (`next/font`)** | Built-in Next.js | — | `Outfit` (`--font-sans`) & `Fraunces` (`--font-display`) |
| **Static Site (`site/`)** | Vanilla HTML5 / CSS3 / JS | N/A | Public GitHub Pages mirror (`site/index.html`, `site/styles.css`) |

**Notable Absence:** `product-spec/brd/EXECUTION-PLAN.md:72` planned shadcn/ui + dashboard charts; **no component library** (shadcn, Radix, Lucide icons, Recharts) is installed—all UI is hand-rolled HTML controls and Tailwind utility classes.

---

## 2. Backend / API Control Plane Stack (`apps/web`)

| Technology | Declared (`package.json`) | Lockfile Resolved | Purpose |
|---|---|---|---|
| **Next.js Route Handlers** | `15.1.0` | `15.1.0` | 24 REST routes under `src/app/api/**` |
| **NextAuth.js** | `^4.24.15` | `4.24.15` | Credentials auth + stateless JWT session strategy (`src/backend/auth.ts`) |
| **Prisma Client & CLI** | `^6.19.3` (root: `^6.11.1`) | `6.19.3` | Postgres ORM; outputs client to `apps/web/node_modules/.prisma/client` |
| **bcryptjs** | `^3.0.3` | `3.0.3` | Password hashing (`cost = 12` in `signup/route.ts:41`) |
| **xlsx (SheetJS)** | `^0.18.5` | `0.18.5` | Excel `.xlsx` workbook generation (`jobs/[id]/export` & `v1/extractions/[id]/export`) |
| **Node.js built-ins** | `crypto`, `fs/promises`, `path` | Node `20` (Netlify) / local `v26.13.0` | SHA-256 key hashing, HMAC-SHA256 webhooks, local file storage |
| **ESLint** | `^9` + `eslint-config-next: 15.1.0` | — | Code linting (`apps/web/eslint.config.mjs`) |
| **Netlify Plugin** | `@netlify/plugin-nextjs: ^5.16.9` | `5.16.9` | Netlify Next.js serverless adapter (`netlify.toml`) |

---

## 3. Root / Infrastructure Dependencies (`package.json`)

| Dependency / Tool | Version | Purpose & Status |
|---|---|---|
| `@neon/config` | `^1.14.8` | Used in `neon.ts` (`defineConfig`) — **inactive at runtime** [Verified] |
| `@neon/env` | `^2.1.11` | Listed in root `package.json`, **unused in source** [Verified] |
| `prisma` / `@prisma/client` (root) | `^6.11.1` | **Version skew** vs `apps/web/package.json` (`^6.19.3`), though root lockfile resolved `6.19.3` |
| **PostgreSQL** | `16-alpine` (`docker-compose.yml`) | Primary relational database (local Docker or Homebrew Postgres / Neon) |
| **GitHub Actions** | `checkout@v4`, `configure-pages@v5`, `upload-pages-artifact@v3`, `deploy-pages@v4` | Deploys `site/` to GitHub Pages on push to `main` |

---

## 4. Python Worker Stack (`apps/worker`)

| Package | Pinned Version (`requirements.txt`) | Purpose |
|---|---|---|
| **Python** | `3.12` (`.python-version`) | Worker runtime (requires ≥3.10 for PEP 604 `X \| Y` syntax) |
| **FastAPI** | `0.115.6` | HTTP health & push-trigger server (`main.py`) |
| **Uvicorn (`[standard]`)** | `0.34.0` | ASGI server |
| **Pydantic** | `2.10.4` | FastAPI dependency (explicitly pinned) |
| **python-multipart** | `0.0.20` | Installed in `requirements.txt`, currently unused by `/jobs/{id}/process` |
| **httpx** | `0.28.1` | Installed in `requirements.txt`, **unused** (`notify.py` uses stdlib `urllib.request`) |
| **PyMuPDF (`fitz`)** | `1.25.3` | PDF reading, native text extraction, image count, PNG rasterization (`Matrix(2,2)`) |
| **Pillow (`PIL`)** | `11.1.0` | Image EXIF transpose, autocontrast, contrast enhancement, projection deskew |
| **pytesseract** | `0.3.13` | Python wrapper for Tesseract CLI OCR (requires system `tesseract` binary; absent in test machine PATH) |
| **psycopg (`[binary]`)** | `3.2.4` | Sync Postgres driver (`dict_row`, `FOR UPDATE SKIP LOCKED` queue claiming) |
| **python-dotenv** | `1.0.1` | Loads root `.env` and `apps/web/.env` |
| **google-generativeai** | `0.8.4` | Primary Stage 3 LLM (`gemini-2.5-flash-lite`) |

---

## 5. Dependency Risks, Outdated/Deprecated APIs & Waste

1. **`xlsx@0.18.5` [HIGH RISK — Security & Maintenance]:** SheetJS ceased publishing new security fixes to npm after `0.18.5`. Known unpatched CVEs exist (Prototype Pollution CVE-2023-30533, ReDoS CVE-2024-22363). Should migrate to `exceljs` or SheetJS CDN tarball if verified.
2. **`google-generativeai==0.8.4` [MEDIUM — Deprecated SDK]:** Google deprecated the `google-generativeai` package in favor of the unified `google-genai` SDK. Additionally, `genai.configure(api_key=...)` (`gemini_flash_lite.py:35`) mutates global module state.
3. **Global `next@15.1.0` [MEDIUM — Patch Currency]:** Early Next.js 15.1.0 release; evaluate upgrading to latest patched 15.x release (for Next.js framework security advisories) and keeping `react`/`react-dom` aligned.
4. **Unused Dependencies [LOW — Bloat]:**
   - `@neon/env` (root `package.json`, never imported) & `@neon/config` (`neon.ts`, never executed in app startup).
   - `httpx==0.28.1` and `python-multipart==0.0.20` in `apps/worker/requirements.txt` (neither is imported anywhere in `apps/worker/app/`).
5. **Dual Non-Workspace `package.json` Setup [LOW — Maintainability]:** Root `package.json` and `apps/web/package.json` maintain separate `package-lock.json` files and divergent declared Prisma versions (`^6.11.1` vs `^6.19.3`), without npm/pnpm workspaces.
6. **System Binary & Environment Drift [Observed Locally]:** On the local workspace inspected (`2026-12-02`), `apps/web/node_modules`, `apps/worker/.venv`, `tesseract`, `psql`, `docker`, and `python3.12` (only `python3` 3.9.6 present) are not installed/present in PATH, so `tsc`, `next lint`, and worker execution cannot run without provisioning those runtimes first.
