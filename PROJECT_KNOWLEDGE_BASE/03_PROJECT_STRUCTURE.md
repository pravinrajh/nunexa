# 03 — Project Structure

> **Confidence:** High — Complete file inventory verified against workspace directory tree (~120 non-git source, config, doc, and fixture files).

---

## 1. Repository Root (`/`)

| File / Directory | Purpose |
|---|---|
| `README.md` | High-level product intro, Netlify vs GitHub Pages overview, quick start. |
| `BUILD-PLAN.md` | Execution log and task checklist across Phases P0–P6. |
| `DEPLOY.md` | GitHub Pages deployment guide (`site/`). |
| `.env.example` | Reference template for DB, NextAuth, Worker URL, Gemini API key, storage, and Razorpay env vars. |
| `package.json`, `package-lock.json` | Root wrapper scripts (`dev`, `build`, `db:generate`, `db:push`, `db:studio`), root Prisma + Neon deps. |
| `docker-compose.yml` | Local `postgres:16-alpine` service (`nunexa-postgres` on port `5432`). |
| `netlify.toml` | Netlify build config targeting `apps/web` (`@netlify/plugin-nextjs`, Node 20). |
| `neon.ts` | Neon config declaring private `uploads` bucket & branch TTL (unused by runtime code). |
| `prisma/schema.prisma` | PostgreSQL data model (14 Prisma models) generating client into `apps/web/node_modules/.prisma/client`. |
| `.github/workflows/pages.yml` | GitHub Actions workflow deploying `site/` to GitHub Pages on push to `main`. |
| `docs/` | `API.md` (B2B v1 curl & webhook spec), `HOST-CHECKLIST.md` (pre-production launch checklist). |
| `product-spec/` | Requirements vault (`README.md` + `brd/{BRD,ARCHITECTURE,DATA-MODEL,API-OUTLINE,AI-EXTRACTION-LOCKED,EXECUTION-PLAN,REUSE-FROM-GNOSIS}.md`). |
| `fixtures/samples/` | Synthetic Indian GST invoice, PO, PAN KYC text + JSON expectations, `manifest.json`, `p1-digital.pdf`, `p1-scan.png`. |
| `scripts/` | Operational & QA scripts (`dev-check.sh`, `ops_cron.sh`, `golden_metrics.py`, `smoke_p3_rules.py`..`smoke_p6_ops.py`). |
| `site/` | Static HTML/CSS showcase mirror (`index.html`, `styles.css`). |
| `apps/web/` | Full Next.js 15 frontend + serverless/Node backend API. |
| `apps/worker/` | Python 3.12 FastAPI OCR/Classify/Extract background worker. |

---

## 2. Web Application (`apps/web/`)

```
apps/web/
├── package.json, package-lock.json, tsconfig.json, next.config.ts, tailwind.config.ts, postcss.config.mjs, eslint.config.mjs
├── public/                        # Default Next.js starter SVGs (file, globe, next, vercel, window) — unused in UI
└── src/
    ├── types/next-auth.d.ts       # Augments NextAuth Session (organizationId, role, organizationName) & JWT (userId)
    ├── app/
    │   ├── layout.tsx             # Root HTML shell, loads Google Fonts (Outfit, Fraunces), wraps <AuthProvider>
    │   ├── globals.css            # Tailwind directives + radial warm paper background & selection tokens
    │   ├── page.tsx               # Main SPA shell (Header nav, StudioHero, BusinessDesk, Gate, AuthDialog)
    │   └── api/
    │       ├── health/route.ts                     # GET DB connectivity check (SELECT 1)
    │       ├── auth/[...nextauth]/route.ts         # NextAuth Credentials handler
    │       ├── auth/signup/route.ts                # POST user + org + admin membership creation
    │       ├── billing/{plans,status,checkout,confirm}/route.ts & razorpay/webhook/route.ts
    │       ├── internal/{job-events,ops}/route.ts  # Worker callback & ops cron endpoints
    │       ├── jobs/{route.ts,[id]/route.ts,[id]/confirm/route.ts,[id]/export/route.ts}
    │       ├── templates/{route.ts,[id]/route.ts,[id]/publish/route.ts}
    │       └── v1/                                 # Public Bearer API key & session endpoints
    │           ├── api-keys/{route.ts,[id]/route.ts}
    │           ├── extractions/{route.ts,[id]/route.ts,[id]/confirm-fields/route.ts,[id]/export/route.ts}
    │           ├── templates/route.ts
    │           ├── usage/route.ts
    │           └── webhooks/{route.ts,[id]/route.ts}
    ├── backend/
    │   ├── db.ts                  # PrismaClient singleton
    │   ├── auth.ts                # NextAuthOptions (CredentialsProvider + JWT + Org lookup)
    │   ├── session.ts             # requireSession() helper
    │   ├── api-auth.ts            # requireApiAuth() (Bearer API key or Session fallback + rate limit + scope check)
    │   ├── api-keys.ts            # nx_live_<8hex>_<base64url> generator + SHA-256 hashing
    │   ├── storage.ts             # Local disk upload writer & path resolution
    │   ├── file-sniff.ts          # Magic-byte verification for PDF, PNG, JPEG, WEBP, TIFF
    │   ├── quota.ts               # Guest cookie session, auth 7-free counter, API org free cap, paid quota snapshot
    │   ├── plans.ts               # Auto-seeds Plan & PlanLimit rows (guest/free/starter/pro/b2b)
    │   ├── billing.ts             # Razorpay order/checkout/webhook signature verification & page consumption
    │   ├── rate-limit.ts          # In-memory 60 req/min sliding-window Map
    │   ├── templates.ts           # Starter Invoice & KYC schemas + starter regex rules + serializer
    │   ├── jobs-public.ts         # Public v1 job serializer
    │   ├── export.ts              # CSV & JSON payload helpers
    │   ├── webhooks.ts            # HMAC-SHA256 webhook signer & single-attempt HTTP dispatcher
    │   ├── usage.ts               # UsageLedger writer & per-template aggregation
    │   └── ops.ts                 # Stuck-job SQL sweeper, retention purger, retentionUntil initializer
    └── frontend/
        ├── auth-provider.tsx      # NextAuth <SessionProvider> wrapper
        ├── extract-panel.tsx      # Studio upload/camera dropzone, WorkSheet (preview, field checkboxes, exports), DocumentShelf
        ├── templates-panel.tsx    # B2B schema builder, field list editor, publish button, read-only rules list
        └── settings-panel.tsx     # Billing plans, API key manager, webhook manager, raw usage JSON, curl guide
```

---

## 3. Python Worker (`apps/worker/`)

```
apps/worker/
├── .python-version                # Pins 3.12
├── README.md                      # Local uvicorn setup instructions
├── requirements.txt
└── app/
    ├── __init__.py
    ├── main.py                    # FastAPI app + lifespan 2s DB poll loop + parse/extract orchestrator
    ├── db.py                      # psycopg connection helper & atomic FOR UPDATE SKIP LOCKED job claiming
    ├── pipeline.py                # Stage 0 classify + Stage 1 PyMuPDF/Tesseract parse + billable page calculation
    ├── image_preprocess.py        # Pillow EXIF transpose, autocontrast, contrast boost, projection deskew, handwriting check
    ├── detect_fields.py           # Regex heuristic Stage 2 field candidate detector (no AI)
    ├── fingerprint.py             # 32-char SHA-256 label fingerprint for Document Memory
    ├── memory.py                  # PostgreSQL DocumentMemory lookup & upsert (rules, counts)
    ├── rules_engine.py            # T3 regex extractor (apply_rules) + post-LLM rule learner (generate_rules_from_extraction)
    ├── extract.py                 # Stage 3 orchestrator: rules (T3) → FallbackChain → custom attempts → memory update
    ├── notify.py                  # POST /api/internal/job-events callback with X-Internal-Secret
    └── extractors/
        ├── types.py               # FieldDef, ExtractResult, FieldExtractor Protocol, FallbackChain
        ├── chain.py               # Env-driven EXTRACTOR_FALLBACK_CHAIN builder
        ├── gemini_flash_lite.py   # Primary Gemini 2.5 Flash-Lite extractor
        └── heuristic.py           # Zero-key regex fallback extractor
```

---

## 4. Unused / Stub / Artifact Files

- `apps/web/public/*.svg` (`file.svg`, `globe.svg`, `next.svg`, `vercel.svg`, `window.svg`): default `create-next-app` icons never referenced by code.
- `neon.ts` & `@neon/env`: configured for Neon buckets, disconnected from `storage.ts` and `pipeline.py`.
- `apps/worker/requirements.txt`: `httpx` and `python-multipart` listed but unused.
- `product-spec/brd/REUSE-FROM-GNOSIS.md`: mentions older `/docs/BRD.md` and `/docs/CURRENT-STAGE.md` from a predecessor repository (`Gnosis`), which do not exist in `nunexa/`.
