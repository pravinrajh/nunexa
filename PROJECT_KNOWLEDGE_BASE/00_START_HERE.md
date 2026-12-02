# Nunexa — Project Knowledge Base Entry Point (`00_START_HERE`)

> **Last Updated:** 2026-12-02  
> **Scope:** Complete technical & product knowledge base for the `nunexa` repository (Phase A Security Stabilisation + Phase 2 Production Infrastructure & Reliability + Phase 3 Billing, Quota Management & Financial Integrity + Phase 4 AI Extraction Intelligence + Phase 5 Product Experience + **Phase 6 Platform Intelligence, Scale & Ecosystem** — see [`PHASE6_COMPLETION_REPORT.md`](./PHASE6_COMPLETION_REPORT.md)).  
> **Rule:** Every claim in this knowledge base distinguishes **[Verified]** (directly inspected in source/runtime), **[Inferred]** (architectural/design implication), and **[Unknown / Gap]** (absent or unverified at runtime).

---

## 1. What This Project Does

**Nunexa** is an India-first document extraction SaaS platform supporting two surfaces on one shared extraction pipeline (`product-spec/brd/BRD.md:14-31`, `README.md:1-6`):

1. **B2C Document Studio & Shelf** (`apps/web/src/app/page.tsx`, `apps/web/src/frontend/extract-panel.tsx`):
   - Guests (1 free job via cookie) and registered users (7 lifetime free jobs, or paid page packs) upload PDFs or images / mobile camera captures of GST invoices, generic invoices, receipts, purchase orders, or KYC documents (PAN/Aadhaar).
   - The Python worker classifies pages, extracts text via PyMuPDF or Tesseract OCR, heuristically detects candidate fields, lets the user pick/add fields, structures values via regex rules (T3) or LLM/heuristic fallback, and exports JSON / CSV (formula-escaped) / XLSX (`exceljs`) / OpenXML DOCX (`docx`).
   - Original uploaded files are deleted from shared object storage (or local dev disk) after successful extraction (`apps/worker/app/main.py` & `storage.py`), while structured results stay on the user's account until org retention expiry.
2. **B2B Schema Registry, REST API (`/api/v1/*`) & Webhooks** (`apps/web/src/frontend/templates-panel.tsx`, `apps/web/src/frontend/settings-panel.tsx`, `apps/web/src/app/api/v1/**`):
   - Organizations define typed field schemas (`Template`), optionally attach starter regex rules, publish immutable versions, generate `nx_live_<prefix>_<secret>` API keys, submit documents via `POST /api/v1/extractions` (async `202` or `Prefer: wait=N`), receive HMAC-SHA256 signed webhooks, inspect per-template usage & estimated INR COGS, and buy page packs via Razorpay (or local test simulation).

---

## 2. Technology Stack Summary

| Layer | Actual Implementation | Reference |
|---|---|---|
| **Web / API** | Next.js `15.5.29` (App Router), React `19.0.0` (lock: `19.3.1`), TypeScript `5`, Tailwind CSS `3.4.1` | `apps/web/package.json` |
| **Auth** | NextAuth `4.24.15` (Credentials + JWT strategy), `bcryptjs` `3.0.3`; API keys via SHA-256 hash | `apps/web/src/backend/auth.ts`, `api-keys.ts` |
| **Database & ORM** | PostgreSQL `16` + Prisma `6.19.3` (web + `prisma/migrations/`); `psycopg[binary]` `3.2.4` raw SQL (worker) | `prisma/schema.prisma`, `apps/worker/app/db.py` |
| **Worker / OCR / AI** | Python `3.12` (`.python-version`), FastAPI `0.115.6`, Uvicorn `0.34.0`, PyMuPDF `1.25.3`, Pillow `11.1.0`, `pytesseract` `0.3.13`, `google-genai` + legacy `google-generativeai` (`GEMINI_MODEL`), modular OCR (`ocr_provider.py`), `boto3>=1.35.0` | `apps/worker/requirements.txt`, [`10_AI_EXTRACTION_PIPELINE.md`](./10_AI_EXTRACTION_PIPELINE.md) |
| **Storage & Rate Limit** | Shared `StorageProvider` (Local dev disk or S3/Cloudflare R2 via `@aws-sdk/client-s3` + presigner); Distributed `RateLimitProvider` (`Upstash` REST / `ioredis` Lua / local memory) | `apps/web/src/backend/storage/`, `rate-limit/` |
| **Exports & Billing** | `exceljs` `4.4.0` + `docx` `9.16.2` (`xlsx` uninstalled); Razorpay REST + Checkout.js + webhook HMAC | `apps/web/src/backend/export.ts`, `billing.ts` |
| **Static Mirror** | Plain HTML/CSS deployed to GitHub Pages via `.github/workflows/pages.yml` | `site/index.html`, `site/styles.css` |

See [`02_TECH_STACK.md`](./02_TECH_STACK.md) for exact versions, lockfile discrepancies, and deprecated dependencies.

---

## 3. Architecture Overview

```
Browser / Integrator
   │
   ▼
Next.js Control Plane (apps/web, port 3000)
   ├── UI: src/app/page.tsx, src/frontend/{extract,templates,settings}-panel.tsx
   ├── REST APIs: src/app/api/{auth,jobs,templates,billing,v1/*,internal/*}
   ├── Writes files → LOCAL_UPLOAD_DIR (./.tmp/uploads/{jobId}/{safeName})
   └── Best-effort HTTP trigger → POST ${WORKER_URL}/jobs/{id}/process
          │
          ▼
PostgreSQL (prisma/schema.prisma) ◄─────── 2s poll (FOR UPDATE SKIP LOCKED)
          ▲                                     │
          └────── Python Worker (apps/worker, port 8000) ──────┘
                    ├── Stage 0/1: classify.py + pipeline.py + ocr_provider.py (PyMuPDF / Tesseract)
                    ├── Stage 1b/2: document_model.py + line_items.py + detect_fields.py
                    ├── T3/3:      extract.py → memory hierarchy → rules_engine → Gemini/heuristic
                    ├── Stage 3b:  validation.py + confidence.py (review-ready evidence)
                    └── Notify:    notify.py → POST /api/internal/job-events → UsageLedger + Webhooks
```

**Important Deployment Reality [Verified]:** In Phase 2, both `apps/web` (`backend/storage/`) and `apps/worker` (`app/storage.py`) were refactored onto a shared `StorageProvider` supporting S3/Cloudflare R2 (`STORAGE_PROVIDER=r2|s3`, short-lived presigned URLs, legacy local fallback) alongside Redis/Upstash distributed rate limiting (`RATE_LIMIT_PROVIDER=upstash|redis`). Production fails closed if `STORAGE_PROVIDER=local` or Redis is unconfigured. An always-on worker host (separate from Netlify serverless functions), managed PostgreSQL (with `prisma migrate deploy`), an S3/R2 bucket, and Redis/Upstash instance are still required for live production deployment. (`neon.ts` remains an unused template helper.)

See [`04_SYSTEM_ARCHITECTURE.md`](./04_SYSTEM_ARCHITECTURE.md) and [`diagrams/system-architecture.md`](./diagrams/system-architecture.md).

---

## 4. Important Business Workflows

1. **B2C Two-Step Extraction** (`extract-panel.tsx` → `POST /api/jobs` → worker parse → `awaiting_selection` → `POST /api/jobs/[id]/confirm` → worker extract → `completed` → `/api/jobs/[id]/export`).
2. **B2B Single-Shot Extraction** (`POST /api/v1/extractions` with `template_id` → pre-fills `selectedFieldsJson` → worker parse → automatically transitions `queued_extract` → extract → `completed` → `notify.py` → `POST /api/internal/job-events` → `UsageLedger` + signed webhooks).
3. **Document Memory Learning Loop (T3)** (`extract.py`, `fingerprint.py`, `rules_engine.py`, `memory.py`): fingerprint → **template rules win** over memory → if required fields hit, skip AI; else LLM/heuristic; merge learned rules safely; `failCount` + quarantine. See [`11_DOCUMENT_MEMORY_AND_RULES.md`](./11_DOCUMENT_MEMORY_AND_RULES.md).
4. **Freemium & Billing Flow** — unchanged Phase 3 semantics. See [`PHASE3_FINANCIAL_DESIGN.md`](./PHASE3_FINANCIAL_DESIGN.md).
5. **Extraction Intelligence (Phase 4)** — real classification, layout/line items, Indian validation, evidence-aware confidence, dual-path Gemini SDK. See [`PHASE4_EXTRACTION_DESIGN.md`](./PHASE4_EXTRACTION_DESIGN.md) and [`10_AI_EXTRACTION_PIPELINE.md`](./10_AI_EXTRACTION_PIPELINE.md).

---

## 5. Critical Source Directories

| Path | Responsibility |
|---|---|
| `prisma/schema.prisma` | Single source of truth for DB schema (includes `CreditLot`, `QuotaReservation`, `PaymentEvent` + extended billing fields); generates client into `apps/web/node_modules/.prisma/client`. |
| `apps/web/src/app/api/` | Next.js Route Handlers (UI endpoints `/api/jobs`, `/api/templates`, `/api/billing`, `/api/auth`, public `/api/v1/*`, internal `/api/internal/*`). |
| `apps/web/src/backend/` | Core TypeScript server services (auth, API auth, quotas, billing, webhooks, exports, ops, file sniffing). |
| `apps/web/src/frontend/` | React client components (`ExtractPanel`, `TemplatesPanel`, `SettingsPanel`, `AuthProvider`). |
| `apps/worker/app/` | FastAPI worker, DB polling/claiming, PDF/image classification & OCR, field detection, Document Memory, rules engine, Stage 3 extractors. |
| `scripts/` & `fixtures/samples/` | Non-test-runner Python smoke scripts (`smoke_p3_rules.py`..`smoke_p6_ops.py`), `golden_metrics.py`, `ops_cron.sh`, and synthetic fixtures. |
| `product-spec/brd/` | Frozen specs (`BRD.md`, `AI-EXTRACTION-LOCKED.md`, `ARCHITECTURE.md`, `DATA-MODEL.md`, `API-OUTLINE.md`, `EXECUTION-PLAN.md`). |
| `site/` | Static HTML/CSS landing & mirror site for GitHub Pages. |

---

## 6. Database Overview (11 Prisma Models)

`Organization`, `User`, `OrganizationMember`, `GuestSession`, `Template`, `Job`, `ApiKey`, `Webhook`, `AuditLog`, `DocumentMemory`, `UsageLedger`, `Plan`, `PlanLimit`, `Subscription` (14 models in `prisma/schema.prisma`).
- **Key pattern:** Tenant records scope by `organizationId`. Since Phase 2 Workstream 6, new guest uploads set `organizationId: null` + `guestSessionId` (no longer creating or attaching the shared `"Guest Pool"` `Organization` row), bypass shared `UsageLedger` / `DocumentMemory`, and preserve strict `nunexa_guest` cookie isolation (`job-access.ts`). `DocumentMemory` and `UsageLedger` still lack Prisma `@relation` FKs (deferred to Phase 3).
- **Migrations baseline:** `prisma/migrations/` now exists with `20261202000000_init_baseline` and `20261202000001_reliability_indexes` (safe `CREATE INDEX IF NOT EXISTS` statements; `prisma migrate deploy` ready for managed Postgres adoption).

See [`05_DATABASE_ARCHITECTURE.md`](./05_DATABASE_ARCHITECTURE.md) and [`diagrams/database-er-diagram.md`](./diagrams/database-er-diagram.md).

---

## 7. Security & Permission Rules (Must-Know Constraints)

1. **Tenant & Guest Isolation:** Authenticated session routes filter strictly by `organizationId: session.user.organizationId`; `/api/jobs/[id]*` resolves either `organizationId` or a verified UUID `nunexa_guest` `GuestSession` (`apps/web/src/backend/job-access.ts`); `/api/v1/*` routes filter by `result.auth.organizationId`.
2. **RBAC & API Key Scopes:** `OrganizationMember.role` (`admin` vs `member`/`api`) is enforced across `/api/templates*`, `/api/v1/*`, and `/api/billing/checkout|confirm`; `POST /api/v1/extractions` requires `tmpl.isPublished === true`.
3. **Billing & SSRF Guards:** Razorpay webhook fails closed (`503`) if `RAZORPAY_WEBHOOK_SECRET` is unset and verifies raw-body HMAC + amount/INR/order atomically; outbound webhooks enforce connection-time DNS-pinned SSRF checks and block 3xx redirects (`apps/web/src/backend/ssrf.ts`).
4. **Stage 3 AI Freeze (`product-spec/brd/AI-EXTRACTION-LOCKED.md`):** AI API keys (`GEMINI_API_KEY`, future `OPENAI_API_KEY`) must **only** live in the worker environment, never in `apps/web` browser bundles or persisted on `Job` rows. Only Stage 3 (`extract.py`) may invoke LLMs; Stages 0–2 and T3 rules must remain AI-free.
5. **Internal Secret Guard:** `/api/internal/job-events`, `/api/internal/ops`, and worker `POST /jobs/{job_id}/process` verify `X-Internal-Secret` in constant time strictly against `INTERNAL_JOB_EVENT_SECRET` (no `NEXTAUTH_SECRET` fallback; `?secret=` query parameter rejected).

See [`13_AUTHENTICATION_AND_SECURITY.md`](./13_AUTHENTICATION_AND_SECURITY.md) and [`audits/security-audit.md`](./audits/security-audit.md).

---

## 8. Key Implementation Conventions & Technical Constraints

- **Monorepo CWD assumption:** `storage.ts:22-32` and `pipeline.py:18-24` resolve `./.tmp/uploads` relative to `apps/web` or `apps/worker` using `../../`. Running either service from another CWD breaks local upload resolution unless `LOCAL_UPLOAD_DIR` is an absolute path.
- **Worker SQL Identifier Quoting:** Prisma generates CamelCase quoted Postgres tables (`"Job"`, `"Template"`, `"DocumentMemory"`, `"Organization"`) and columns (`"organizationId"`, `"selectedFieldsJson"`). Worker queries in `apps/worker/app/db.py` and `memory.py` MUST double-quote identifiers.
- **Python Version Constraint:** Worker code uses PEP 604 union syntax (`dict[str, Any] | None`, `from __future__ import annotations` helps annotations, but runtime/typing requires Python 3.10+; `.python-version` specifies `3.12`).
- **Frozen JSON API Style:** Public API uses `snake_case` keys (`job_id`, `template_id`, `billable_pages`, `error: { code, message }`); Prisma/internal `GET /api/jobs` mixes `camelCase` (`fileName`, `pageCount`) in list view and `snake_case` in detail view!

---

## 9. Knowledge Base Index

### Guidelines & Core Overview
- [`AI_WORKING_GUIDELINES.md`](./AI_WORKING_GUIDELINES.md) — **Mandatory operating protocol & update checklist for AI assistants**
- [`01_PROJECT_OVERVIEW.md`](./01_PROJECT_OVERVIEW.md) — Product mission, B2C vs B2B modules, spec vs implementation status
- [`02_TECH_STACK.md`](./02_TECH_STACK.md) — Complete dependency inventory, version audit, deprecations & CVEs
- [`03_PROJECT_STRUCTURE.md`](./03_PROJECT_STRUCTURE.md) — Directory & file-by-file inventory with responsibilities
- [`04_SYSTEM_ARCHITECTURE.md`](./04_SYSTEM_ARCHITECTURE.md) — Control plane vs processing plane, pipeline stages, queue & storage mechanics

### Data, Business Logic & Domain Modules
- [`05_DATABASE_ARCHITECTURE.md`](./05_DATABASE_ARCHITECTURE.md) — All 14 tables, columns, indexes, missing FKs, concurrency & query audit
- [`06_BUSINESS_LOGIC.md`](./06_BUSINESS_LOGIC.md) — End-to-end workflows, status state machine, rules engine, quota & billing rules
- [`07_USER_ROLES_AND_PERMISSIONS.md`](./07_USER_ROLES_AND_PERMISSIONS.md) — Guest, Free User, Paid User, B2B Admin/Member/API Key & System actors
- [`08_MODULE_DOCUMENTATION.md`](./08_MODULE_DOCUMENTATION.md) — Deep module cards (Auth, Studio, Documents, Templates, Worker OCR, Memory/T3, Public API, Billing, Ops)

### Implementation Deep-Dives
- [`09_API_DOCUMENTATION.md`](./09_API_DOCUMENTATION.md) — Every internal, billing, public `/v1`, and worker HTTP endpoint documented from code
- [`10_AI_EXTRACTION_PIPELINE.md`](./10_AI_EXTRACTION_PIPELINE.md) — Stage 0–3b extraction lifecycle (Phase 4)
- [`10_FRONTEND_ARCHITECTURE.md`](./10_FRONTEND_ARCHITECTURE.md) — Next.js App Router pages, client state, polling, static `site/` mirror
- [`11_DOCUMENT_MEMORY_AND_RULES.md`](./11_DOCUMENT_MEMORY_AND_RULES.md) — Rule hierarchy, merge, failCount, quarantine
- [`11_BACKEND_ARCHITECTURE.md`](./11_BACKEND_ARCHITECTURE.md) — `apps/web/src/backend/*` and `apps/worker/app/*` internals
- [`12_UI_UX_DESIGN_SYSTEM.md`](./12_UI_UX_DESIGN_SYSTEM.md) — Palette, typography, tokens, layout patterns, usability & responsive critique
- [`13_AUTHENTICATION_AND_SECURITY.md`](./13_AUTHENTICATION_AND_SECURITY.md) — Auth flows, key hashing, HMAC, magic-byte sniffing, vulnerability summary
- [`14_INTEGRATIONS.md`](./14_INTEGRATIONS.md) — Gemini AI, Razorpay, Tesseract/PyMuPDF, Webhooks, GitHub Pages, Neon/Netlify
- [`15_DEPLOYMENT_AND_INFRASTRUCTURE.md`](./15_DEPLOYMENT_AND_INFRASTRUCTURE.md) — Local dev, Docker, Netlify/GitHub Pages vs production topology gap
- [`16_TESTING_AND_QUALITY.md`](./16_TESTING_AND_QUALITY.md) — Smoke scripts, golden metrics, test coverage gaps, static checks
- [`17_PERFORMANCE_AND_SCALABILITY.md`](./17_PERFORMANCE_AND_SCALABILITY.md) — Bottlenecks, memory/CPU hotspots, polling overhead, scaling architecture
- [`PHASE3_FINANCIAL_DESIGN.md`](./PHASE3_FINANCIAL_DESIGN.md) — CreditLot / QuotaReservation design
- [`PHASE4_EXTRACTION_DESIGN.md`](./PHASE4_EXTRACTION_DESIGN.md) — Extraction intelligence design + baselines
- [`PHASE_5_PRODUCT_EXPERIENCE_AUDIT.md`](./PHASE_5_PRODUCT_EXPERIENCE_AUDIT.md) — Phase 5 UX audit
- [`PHASE_5_PRODUCT_EXPERIENCE.md`](./PHASE_5_PRODUCT_EXPERIENCE.md) — Phase 5 IA, workflows, and delivery notes
- [`PHASE6_COMPLETION_REPORT.md`](./PHASE6_COMPLETION_REPORT.md) — Phase 6 platform completion report
- [`PHASE6_PLATFORM_AUDIT.md`](./PHASE6_PLATFORM_AUDIT.md) — Phase 6 engineering audit

### Technical Debt, Improvement & Governance
- [`18_KNOWN_ISSUES_AND_TECHNICAL_DEBT.md`](./18_KNOWN_ISSUES_AND_TECHNICAL_DEBT.md) — Exhaustive catalog of verified bugs, dead code, and spec drift
- [`19_IMPROVEMENT_RECOMMENDATIONS.md`](./19_IMPROVEMENT_RECOMMENDATIONS.md) — Detailed P0–P3 improvement cards (problem, evidence, solution, ROI, risk)
- [`20_PRODUCT_ROADMAP.md`](./20_PRODUCT_ROADMAP.md) — Sequenced Immediate / Short / Medium / Long-term roadmap & dependencies
- [`21_ARCHITECTURAL_DECISIONS.md`](./21_ARCHITECTURAL_DECISIONS.md) — ADRs extracted from code, git commits, and locked specs
- [`22_GLOSSARY.md`](./22_GLOSSARY.md) — Domain, OCRia/LiteParse, Indian tax/KYC, and codebase terms
- [`23_CHANGELOG.md`](./23_CHANGELOG.md) — Historical git milestone ledger (`3825610` → `3a84638`) + KB creation

### Visual Diagrams (`diagrams/`) & Specialist Audits (`audits/`)
- [`diagrams/system-architecture.md`](./diagrams/system-architecture.md)
- [`diagrams/database-er-diagram.md`](./diagrams/database-er-diagram.md)
- [`diagrams/application-flow.md`](./diagrams/application-flow.md)
- [`diagrams/module-dependencies.md`](./diagrams/module-dependencies.md)
- [`audits/security-audit.md`](./audits/security-audit.md)
- [`audits/performance-audit.md`](./audits/performance-audit.md)
- [`audits/code-quality-audit.md`](./audits/code-quality-audit.md)
- [`audits/accessibility-audit.md`](./audits/accessibility-audit.md)
- [`audits/testing-audit.md`](./audits/testing-audit.md)
- [`audits/ui-ux-audit.md`](./audits/ui-ux-audit.md) — Full UI/UX audit (post–Phase 6; code + guest browser)
- [`audits/ui-ux-redesign-blueprint.md`](./audits/ui-ux-redesign-blueprint.md) — Redesign tokens, surfaces, R0–R7 roadmap

---

## 10. How to Keep This Knowledge Base Updated

Whenever code, schema, APIs, workflows, or configs change:
1. Follow [`AI_WORKING_GUIDELINES.md`](./AI_WORKING_GUIDELINES.md) before and after editing.
2. Complete the **Documentation Update Checklist** at the bottom of `AI_WORKING_GUIDELINES.md`.
3. Add an entry to [`23_CHANGELOG.md`](./23_CHANGELOG.md) and update affected `0X_*.md`, `diagrams/*.md`, or `audits/*.md` files.
