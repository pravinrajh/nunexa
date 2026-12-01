# Nunexa — Build Plan

**Brand:** Nunexa  
**Specs:** [`../product-spec/brd/`](../product-spec/brd/)  
**Host:** Deferred — develop on **local Docker Postgres**; buy Railway/Fly/VPS later  
**OCRia-nano in prod:** No for v1 (license) — use LiteParse + PaddleOCR  

**Rule:** P0 → P6 in order. **Never skip P1 (Classify).**

---

## Current decisions

| Item | Choice |
|---|---|
| Brand | Nunexa |
| Code | New folder `nunexa/` |
| Host | Buy later |
| Local DB | `docker compose up -d` (Postgres) |
| LLM | Gemini Flash-Lite primary; gpt-4o-mini fallback (keys when needed) |

---

## Repo layout

```
nunexa/
  BUILD-PLAN.md          ← this file
  README.md
  .env.example
  docker-compose.yml     ← local Postgres only
  prisma/schema.prisma   ← shared DB schema
  apps/
    web/                 ← Next.js (B2C + B2B + /api/v1)
    worker/              ← Python classify + parse + extract
  fixtures/samples/      ← India GST / KYC test files (you add)
  scripts/               ← seed, migrate helpers
```

`product-spec/` stays the requirements vault. Do not put product code there.

---

## Phase schedule

| Phase | Focus | Est. | Done when |
|---|---|---|---|
| **P0** | Foundation | ~1 wk | Login, org, empty Nunexa UI shells, DB up locally |
| **P1** | Classify + Pass-A | ~2 wk | Every job has classification + preview text |
| **P2** | B2C MVP | ~2 wk | Guest 1 + free 7 + field select + CSV/XLSX/DOCX |
| **P3** | Templates + Memory | ~2 wk | Multi-template + rules path on repeat invoice |
| **P4** | API + webhooks | ~2 wk | curl + webhook.site integration works |
| **P5** | Billing | ~1–2 wk | Razorpay test + quotas enforced |
| **P6** | India harden | ~2 wk | Golden-set metrics; then buy host & deploy |

---

## P0 — Foundation (start here)

### Goals
- Nunexa branding on empty app
- Postgres via Docker Compose
- Prisma: Organization, User, Membership (+ stub Job/Template)
- Auth: signup/login → creates org
- Shells: B2C Extract | B2B Templates | Settings (placeholders)
- Worker health endpoint only

### Tasks
1. [x] `.env` + local Postgres (Homebrew; Docker optional — not installed on this Mac)
2. [x] `npx prisma db push` from `nunexa/`
3. [x] NextAuth credentials in `apps/web`
4. [x] Signup API creates User + Organization + admin Membership
5. [x] Home page: login/signup + authenticated tab shells
6. [x] `apps/worker` FastAPI `/health`
7. [x] README documents local run (host deferred)

### Acceptance
- [x] Postgres up (brew `postgresql@16` + DB `nunexa`)
- [x] Signup → login → Nunexa dashboard shells
- [x] Two users = two orgs (verified via signup API)
- [x] Worker health on `:8000`

### Explicitly skip in P0
Deploy, OCR, billing, API keys UI polish.

---

## P1 — Classify + Pass-A ★

### Goals
OCRia-style Stage 0 + 1 in `apps/worker`.

### Tasks
1. [x] Job create from web → `status=queued` in DB
2. [x] Worker polls queued jobs (`FOR UPDATE SKIP LOCKED` or simple claim)
3. [x] Classifier → `DocumentProfile` + per-page `needs_ocr` / layout reasons
4. [x] Digital PDF: PyMuPDF native text; image/scan: Tesseract when installed (Paddle later)
5. [x] Save `classification_json` + `preview_markdown` on Job
6. [x] Web: upload → poll → show preview below upload

### Acceptance
- [x] Digital PDF: mostly T0 / `needs_ocr=false` when text layer present
- [x] Image upload: `needs_ocr=true` + OCR/preview path
- [x] Classification visible in job JSON / UI

---

## P2 — B2C MVP

### Tasks
1. [x] Auto-detect fields from preview/blocks (heuristics, no AI)
2. [x] Checklist UI + custom field + attempt log
3. [x] Stage 3 extract — Gemini Flash-Lite first, ordered fallback (`heuristic` if no key)
4. [x] Export JSON / CSV / XLSX / DOC
5. [x] Guest 1 job; auth 7 lifetime counter (`freeJobsUsed`)
6. [x] Delete original after extract; history list
7. [x] Camera capture input (`capture="environment"`)
8. [x] Confidence badges

### Acceptance
- [x] Guest blocked on 2nd try (GUEST_QUOTA_EXCEEDED)
- [x] 8th auth job blocked (QUOTA_EXCEEDED / 402)
- [x] CSV/XLSX from selected extracted fields only

---

## P3 — Templates + Document Memory

### Tasks
1. [x] Template CRUD + publish immutable version
2. [x] Sample → field pick → save (template fields + draft editor; extract can attach template)
3. [x] DocumentMemory fingerprint + rules JSON
4. [x] Rules engine before LLM (T3)
5. [x] Auto-suggest rules after LLM success (memory upsert)

### Acceptance
- [x] Org has Invoice + KYC templates (`GET /api/templates?seed=1`)
- [x] Repeat same-layout invoice can skip LLM when rules complete (`scripts/smoke_p3_rules.py`)

---

## P4 — Public API + webhooks

### Tasks
1. [x] API keys (hash; show once) — Settings + `/api/v1/api-keys`
2. [x] `POST/GET /api/v1/extractions`, export, confirm-fields
3. [x] Webhooks + HMAC (`X-Signature` / `X-Timestamp`)
4. [x] Usage ledger per `template_id` (`UsageLedger` + `/api/v1/usage`)
5. [x] Rate limit (60/min) + curl docs (`docs/API.md`, Settings panel)

### Acceptance
- [x] curl with key → 202 → completed JSON (`scripts/smoke_p4_api.py`)
- [x] Signed webhook delivery (local receiver / webhook.site)
- [x] Revoked key → 401

---

## P5 — Billing (still local / test keys)

### Tasks
1. [x] PlanLimit enforcement (guest/free/paid pages)
2. [x] Razorpay test mode (+ local simulate when keys absent)
3. [x] Billable pages from classification (camera 1.5×)
4. [x] Fallback model chain + cost log (`UsageLedger.costInrEstimate` / `tierMixJson`)

### Acceptance
- [x] Free exhausted → checkout test path (Settings → Billing)
- [x] Ledger matches usage (`scripts/smoke_p5_billing.py`)

---

## P6 — India harden → then buy host

### Tasks
1. [x] Golden set under `fixtures/samples/` (+ `manifest.json`)
2. [x] Measure BRD metrics (`scripts/golden_metrics.py`); camera deskew/contrast + handwriting → T2
3. [x] Stuck-job sweeper + retention cron (`/api/internal/ops`, `scripts/ops_cron.sh`)
4. [x] Security pass (magic-byte sniff, API key audit log, webhook HMAC already in P4)
5. [ ] **Then** buy host + domain — see [`docs/HOST-CHECKLIST.md`](./docs/HOST-CHECKLIST.md)
6. [ ] Deploy web + worker + managed Postgres + R2/S3 (after buy)

### Acceptance
- [x] Metrics meet header/doc-type targets; line-item F1 documented as gap
- [x] Stuck `processing` jobs marked failed by sweeper (`scripts/smoke_p6_ops.py`)
- [x] Retention cron clears expired extracted payloads

### Host buy checklist (later)
See **[`docs/HOST-CHECKLIST.md`](./docs/HOST-CHECKLIST.md)** — do not buy until soft-launch ready.

---

## Week view (full-time solo)

| Week | Phase |
|---|---|
| 1 | P0 |
| 2–3 | P1 |
| 4–5 | P2 |
| 6–7 | P3 |
| 8–9 | P4 |
| 10 | P5 |
| 11–12 | P6 + host |

---

## Daily loop (while building)

1. Pick next unchecked task in current phase  
2. Implement smallest slice  
3. Test on one India PDF or image  
4. Tick acceptance item  
5. Do not start next phase until current acceptance passes  

---

## Immediate next command

```bash
cd nunexa
cp .env.example .env
docker compose up -d
cd apps/web && npm install   # if needed
# then start P0 auth + prisma migrate
```

Say **“Start P0”** in Agent mode to implement foundation code next.
