# Execution Plan — How We Build This

**Source of truth requirements:** [BRD.md](./BRD.md)  
**Audience:** Solo developer  
**Duration estimate:** ~10–14 weeks calendar (part-time stretch longer)  
**Rule:** Ship P0→P6 in order. **Never skip P1 (Classify).** Wrong classification poisons every later feature.

---

## 0. Before writing code (1–2 days)

### Checklist
- [x] Brand: **Nunexa**
- [x] App folder: **`nunexa/`**
- [x] Host: **deferred** — local Docker Postgres first; buy later
- [ ] Confirm: **no OCRia-nano in production v1** unless commercial license obtained
- [ ] Create Google AI Studio key (Flash-Lite) + OpenAI key (fallback) — needed P2+
- [ ] Create Razorpay test account (needed by P5; can wait)

### Active build guide

Use **[`../../nunexa/BUILD-PLAN.md`](../../nunexa/BUILD-PLAN.md)** for day-to-day tasks.

### Folder shape (created)

```
product-spec/          # requirements
nunexa/
  apps/web/            # Next.js
  apps/worker/         # Python
  prisma/
  docker-compose.yml   # local Postgres
  BUILD-PLAN.md
```

---

## Phase map

| Phase | Name | Weeks | Depends on | Deliverable |
|---|---|---|---|---|
| **P0** | Foundation & brand shell | 1 | — | Auth, empty B2C/B2B shells, DB |
| **P1** | Classify + Pass-A parse | 2 | P0 | Every job has profiles + preview markdown |
| **P2** | B2C MVP | 2 | P1 | Guest 1, free 7, field select, exports |
| **P3** | Templates + Document Memory | 2 | P1 | Multi-template, T3 rules path |
| **P4** | Public API + webhooks | 2 | P3 | External integration works |
| **P5** | Billing & limits | 1–2 | P2+P4 | Razorpay, quotas, fallback metering |
| **P6** | India harden | 2 | P2–P5 | Golden set metrics met |

Parallel tip: P3 template editor UI can start while P1 worker matures, but **do not** wire extract until classify works.

---

## P0 — Foundation & brand shell (~1 week)

### Goals
- Product named in UI/metadata (working title OK)
- Postgres + Prisma (or equivalent) with org/user basics
- Email/password auth (NextAuth credentials OK — Gnosis pattern)
- Empty tabs: B2C Extract | B2B Templates (stub) | Settings
- Env template: `DATABASE_URL`, `NEXTAUTH_*`, LLM keys placeholders

### Tasks
1. Scaffold Next.js app (or fork Gnosis and strip brand)
2. Apply multi-tenant models: Organization, User, Membership (see DATA-MODEL)
3. Login / signup → creates org + admin membership
4. Auto-seed disabled for production; seed script for local only
5. Deploy empty app to Railway/Fly with Postgres

### Reuse from Gnosis
- `src/lib/auth.ts`, auth routes, org scoping pattern
- Prisma org/user/member shape
- shadcn UI kit

### Acceptance
- [ ] New user signs up, lands in empty dashboard
- [ ] Two orgs cannot see each other’s data (even empty queries scoped)
- [ ] App title ≠ “Gnosis” (unless temporary)

### Exit → P1
DB + auth stable; worker repo/folder created empty with Hello healthcheck.

---

## P1 — Classify + Pass-A parse (~2 weeks)  ★ CRITICAL

### Goals
Implement the OCRia-style **Stage 0 + Stage 1**:
- Complexity / page classification
- Native text vs OCR routing
- `ParsedDocument` (markdown + blocks)
- Job record stores `DocumentProfile` + `PageProfiles`

### Tasks
1. Python worker skeleton: consume `job_id` from queue/DB
2. Integrate LiteParse `is_complex` **or** equivalent classifier emitting same fields
3. Pass-A: digital extract; PaddleOCR for `needs_ocr` pages
4. Build blocks (heading/paragraph/table/figure) best-effort
5. Next.js: upload → create job → poll → show **preview** (markdown/text)
6. Persist classification JSON on job
7. Delete original from object storage after parse preview ready (or after full extract — prefer after successful Stage 3 in P2; in P1 may keep until extract exists)

### Do not build yet
Field picker UX polish, billing, webhooks.

### Acceptance
- [ ] Digital GST PDF: most pages `needs_ocr=false`, preview has readable text
- [ ] Phone photo / scan: `needs_ocr=true`, OCR text in preview
- [ ] Mixed PDF: per-page tiers differ
- [ ] Job detail API returns `classification` object
- [ ] Unit/fixture test: at least 3 sample India docs classified sanely

### Exit → P2
Preview path works end-to-end; classification trusted on golden samples.

---

## P2 — B2C MVP (~2 weeks)

### Goals
Consumer product slice: freemium + select fields + exports.

### Tasks
1. Auto field detection from blocks/labels (heuristics + optional cheap LLM)
2. UI: checklist of detected fields under preview
3. Custom field input → search attempt → `CustomFieldAttempt` log
4. Stage 3 extract for selected fields (Flash-Lite)
5. Exports: JSON, CSV, XLSX, DOCX
6. Guest session (1 job); auth counter (7 lifetime)
7. History timeline; retention setting stub (default 30d)
8. Confidence badges on fields
9. Camera capture input (mobile `capture` / getUserMedia simple path)

### Acceptance
- [ ] Guest completes 1 job; blocked on 2nd until signup
- [ ] New user completes 7 jobs free; 8th blocked with paywall stub
- [ ] Select 3 of 10 fields → CSV has only those columns
- [ ] Custom field logged found or missed
- [ ] Original file deleted after success; history still lists job

### Exit → P3
B2C demoable on real India invoice + one KYC image.

---

## P3 — Templates + Document Memory (~2 weeks)

### Goals
B2B template builder + learning loop (T3 rules).

### Tasks
1. Template CRUD + publish (immutable version)
2. Sample upload → detect fields → admin edits → save
3. Optional per-field instruction/prompt
4. Document Memory: fingerprint + label map + rules JSON
5. Rules engine (Gnosis regex design concept): try rules before LLM
6. Auto-generate rule candidates after successful LLM extract
7. Per-template `pipeline` / fallback model list (config only; enforce in P4/P5)

### Acceptance
- [ ] Org has Invoice + KYC templates simultaneously
- [ ] Second upload of same vendor layout hits T3 (or partial rules) without full LLM when rules complete
- [ ] Published template version does not change when draft edited

### Exit → P4
At least one template + Memory path proven on sponsor-style GST invoice.

---

## P4 — Public API + webhooks (~2 weeks)

### Goals
UNFYD-like integration surface.

### Tasks
1. API keys (hash at rest, show once)
2. `POST /v1/extractions` → 202 + job_id (file + template_id)
3. `GET /v1/extractions/{id}` poll
4. Export endpoint
5. Webhook CRUD + HMAC sign + retry (simple: 3 tries)
6. Rate limit per key
7. Usage ledger rows with `template_id`
8. Public docs page with curl examples
9. Optional `Prefer: wait=15` short sync

### Acceptance
- [ ] curl with API key extracts against published template
- [ ] Webhook receives completed event with signature
- [ ] Revoked key → 401
- [ ] Usage shows counts split by template

### Exit → P5
External “client portal” can be simulated with curl + webhook.site.

---

## P5 — Billing & limits (~1–2 weeks)

### Goals
Money + enforcement.

### Tasks
1. PlanLimit table + enforce on guest/free/paid
2. Razorpay subscriptions or credit packs
3. Billable page counting from classification
4. Fallback model chain execution + cost logging
5. Paywall UI when free exhausted
6. B2B per-page or pack pricing

### Acceptance
- [ ] Free user blocked at 8th job with checkout path
- [ ] Paid plan increases quota
- [ ] Ledger matches jobs × billable pages
- [ ] Fallback run recorded when primary fails / low confidence

### Exit → P6
You can charge a test customer in Razorpay test mode.

---

## P6 — India harden (~2 weeks)

### Goals
Quality bar for launch geography.

### Tasks
1. Golden set: GST invoices, PO, PAN/Aadhaar samples (permissioned)
2. Measure F1 / classification accuracy vs BRD §12
3. Tune deskew/contrast for camera
4. Handwriting: escalate T2; never silent wrong high confidence
5. Ops: audit log review, retention cron, stuck-job sweeper
6. Security pass: key hashing, webhook secrets, file type sniffing

### Acceptance
- [ ] Metrics meet or documented gaps with fix plan
- [ ] Stuck `processing` jobs marked failed by sweeper
- [ ] Retention cron deletes expired extracted payloads

### Exit → Launch
Soft launch India; gather real COGS; adjust price.

---

## Week-by-week (aggressive solo full-time)

| Week | Focus |
|---|---|
| 1 | P0 |
| 2–3 | P1 |
| 4–5 | P2 |
| 6–7 | P3 |
| 8–9 | P4 |
| 10 | P5 |
| 11–12 | P6 |

Part-time: multiply by ~1.5–2.

---

## Definition of Done (any phase)

1. Acceptance checkboxes in that phase checked  
2. `product-spec` decision log updated if requirements changed  
3. Manual test notes on at least one real India document  
4. No secrets committed  

---

## What NOT to do early

- ❌ Don’t build billing before B2C extract works  
- ❌ Don’t call expensive vision LLM on every digital page  
- ❌ Don’t skip storing PageProfiles  
- ❌ Don’t ship OCRia-nano in prod without license  
- ❌ Don’t split B2C and B2B into two codebases  
- ❌ Don’t perfect handwriting before classify + digital path are solid  

---

## Immediate next actions (today)

1. Read [BRD.md](./BRD.md) once end-to-end  
2. Tick open decisions in [../README.md](../README.md)  
3. Choose Option A vs B (new app folder vs rebrand Gnosis)  
4. Start **P0** scaffold  

When ready for implementation in Agent mode, say: **“Start P0”** (and brand name if decided).
