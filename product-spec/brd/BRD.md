# Business Requirements Document (BRD) v2.0

**Product:** Nunexa — India-first document extraction platform (B2C + B2B)  
**Brand:** Nunexa (locked for current build; domain/host later)  
**App folder:** `/nunexa/`  
**Version:** 2.0  
**Date:** 2026-11-30  
**Owner:** Solo developer  
**Status:** Ready for execution  
**Inspired by:** LlamaIndex OCRia-nano-1 + LiteParse complexity routing  
**Supersedes for this product:** `/docs/BRD.md` (Gnosis-era plan)

---

## 1. Vision

Build an iLovePDF-style website with **two modules** on **one extraction engine**:

| Module | Who | Outcome |
|---|---|---|
| **B2C** | Consumers / guest | Upload or camera → preview → select fields → CSV / Excel / DOC |
| **B2B** | Companies / integrators | Templates + API + webhooks → structured JSON into ERP/portal/apps |

**Product principle:** Configurable extraction into a customer-defined schema — not a generic PDF converter.

**Architecture principle (from OCRia / LiteParse):**

> Classify every file and page first. Use native PDF text when present. Run OCR only where needed. Escalate hard pages to a stronger model. Remember fingerprints so future similar documents route correctly and need less AI.

---

## 2. Goals and non-goals

### Goals (phase 1 — India)
- Invoices (esp. GST), PDFs, images, camera capture, KYC
- English + mixed language → normalize extracted field values to English where possible
- Freemium: guest 1 try; registered 7 lifetime free; then paid
- Low COGS via classification + rules memory + cheap LLM
- Solo-operable stack

### Non-goals (v1)
- Chart-to-table extraction
- Training own foundation OCR weights
- 100% handwriting accuracy promise
- Global multi-country tax packs
- Separate engines for B2C vs B2B
- Shipping OCRia-nano weights in a competing SaaS without LlamaIndex commercial license

---

## 3. Personas

| Persona | Needs |
|---|---|
| Guest | One free try, no account |
| B2C user | Fast extract, field picker, exports, history |
| B2B admin | Templates, keys, webhooks, usage by template |
| B2B integrator | Simple API, async jobs, webhooks, stable JSON |
| Operator (you) | Costs, logs, quotas, retention, fallbacks |

---

## 4. Locked product decisions

| # | Topic | Decision |
|---|---|---|
| 1 | Brand | **Nunexa** (new brand; not Gnosis). Host/domain buy later |
| 2 | Doc types v1 | GST invoice, invoice, PO, receipt, KYC; PDF + image + camera |
| 3 | Language | EN + mixed; try to normalize fields to English |
| 4 | B2C fields | Auto-detect → select; custom name → AI search + success/fail log |
| 5 | Free | Guest 1; auth 7 lifetime |
| 6 | Paid | Price from measured COGS; meter billable pages; per-template B2B |
| 7 | B2B | One org, many templates; one API + `template_id`; fallback model chain |
| 8 | Integration | Async + webhook + poll; optional short sync wait |
| 9 | Retention | Delete original after extract; keep extracted history; B2C timeline + retention option; B2B org policy |
| 10 | Camera / handwriting | In v1; confidence flags |
| 11 | Page limits | Configurable; defaults in §10 |
| 12 | Geography | India first |

---

## 5. User stories and acceptance

### B2C

| ID | Story | Acceptance |
|---|---|---|
| US-C01 | Guest extracts once without login | Second guest attempt requires signup |
| US-C02 | Registered user gets 7 lifetime free jobs | Counter does not monthly-reset |
| US-C03 | Upload PDF/PNG/JPG or capture via camera | File validated; unsupported types rejected clearly |
| US-C04 | After upload, preview appears below | Shows extracted text/layout preview |
| US-C05 | Auto-detected fields shown as checklist | User selects subset |
| US-C06 | Custom field if missing | System searches; log records found/missed |
| US-C07 | Export CSV / XLSX / DOCX / JSON | Downloads match selected fields |
| US-C08 | Original file deleted after extract | Binary removed; metadata/result retained per policy |
| US-C09 | History timeline with retention choice | User can set 7/30/90 days (paid may allow longer) |
| US-C10 | Low-confidence fields flagged | Confidence &lt; threshold visually marked |

### B2B

| ID | Story | Acceptance |
|---|---|---|
| US-B01 | Admin creates multiple templates | Invoice, PO, Receipt, KYC, etc. |
| US-B02 | Sample upload → choose fields → publish | Published version immutable |
| US-B03 | Integrator calls API with `template_id` | 202 + `job_id` |
| US-B04 | Poll or webhook receives JSON | HMAC signature verifies |
| US-B05 | Usage tracked per template | Ledger filterable by template |
| US-B06 | Primary model fails → fallback | Chain runs; which model used is logged |
| US-B07 | Org sets retention days | Expired extracted data purged by job |

### Engine / classification

| ID | Story | Acceptance |
|---|---|---|
| US-E01 | Every job classified before heavy OCR | `DocumentProfile` + `PageProfile[]` persisted |
| US-E02 | Digital pages skip OCR | `needs_ocr=false` pages use native text |
| US-E03 | Mixed PDF OCRs only needed pages | Cost estimate ≈ OCR page count |
| US-E04 | Output includes layout blocks | heading / paragraph / table / figure + bboxes when available |
| US-E05 | Known fingerprint uses rules path | No LLM when rules satisfy required fields |
| US-E06 | Hard page escalates | Handwriting / low quality → Pass-B; logged |

---

## 6. OCRia / LiteParse concept adoption

### 6.1 What we adopt

| Concept | Our implementation |
|---|---|
| Tiny first-pass for everyday docs | **Pass-A** local CPU parser |
| Large model only for hard pages | **Pass-B** escalator |
| Native PDF text first | Digital path |
| OCR only where text missing/garbage | Page `needs_ocr` routing |
| Layout blocks + tables | `ParsedDocument` blocks |
| Markdown / JSON + bboxes | Internal parse artifact |
| `is_complex`-style pre-check | **Mandatory Stage 0 — Classify** |
| Multilingual script handling | Mixed India scripts → EN field normalize |
| Charts stay images | No chart model in v1 Pass-A |

### 6.2 Why file/page category must be correct

Wrong category → wrong layout path forever:
- Digital GST sent to heavy OCR → slow, spacing damage  
- Camera KYC on text-only path → empty result  
- Multi-column PO as single column → wrong fields  
- Repeat vendor still billed for LLM → cost + drift  

**Rule:** Persist classification on every job; Document Memory stores fingerprint → preferred tier for next time.

### 6.3 Taxonomy

**Source:** `pdf_digital` | `pdf_scanned` | `pdf_mixed` | `image_upload` | `camera_capture`  

**Doc type:** `gst_invoice` | `invoice_generic` | `purchase_order` | `receipt` | `kyc_aadhaar` | `kyc_pan` | `kyc_other` | `unknown`  

**OCR reasons (LiteParse-aligned):** `scanned` | `no-text` | `sparse-text` | `embedded-images` | `garbled` | `vector-text` | `annotation-text` | `camera_blur` | `rotated` | `handwriting_suspected`  

**Layout reasons:** `multi-column` | `table-likely` | `dense-graphics`  

**Pipeline tiers:**

| Tier | When | Engine |
|---|---|---|
| T0 | Digital, simple | Native text only |
| T1 | Routine scan / simple table / decent camera | Pass-A |
| T2 | Handwriting, degrade, complex table fail, low confidence | Pass-B |
| T3 | Memory fingerprint + rules hit | Rules engine (no LLM) |

Tiers may differ **per page** inside one file.

---

## 7. Pipeline (single engine for B2C + B2B)

```
Upload / Camera
  → Validate (type, size, page cap, quota)
  → STAGE 0 CLASSIFY  (DocumentProfile + PageProfiles + cost estimate)
  → STAGE 1 PARSE     (Pass-A per page tier; native ∪ OCR; blocks)
  → STAGE 2 DETECT    (auto fields OR template schema; Memory lookup)
  → B2C: preview + user confirm fields
    B2B: template fields
  → STAGE 3 STRUCTURE (T3 rules | cheap LLM | fallback chain)
  → Validate + confidence
  → Export / JSON / Webhook
  → Delete original (default)
  → History + Document Memory update
```

---

## 8. Technology recommendations

| Layer | Choice | Notes |
|---|---|---|
| Control UI + API | Next.js + TypeScript | Can fork patterns from Gnosis |
| Worker | Python (FastAPI + queue consumer) | OCR/classify native here |
| DB | PostgreSQL | Multi-tenant |
| Queue | DB-backed first; Redis later | Solo-simple |
| Files | R2/S3 with TTL | Delete after extract |
| Payments | Razorpay | India |
| Pass-A parse | LiteParse (Apache) + PaddleOCR | Commercial-safe default |
| Pass-A alt | LiteParse + OCRia-nano | **Only with commercial license** |
| Structure LLM | Gemini 2.5 Flash-Lite primary | gpt-4o-mini fallback |
| Rules | Regex/layout rules per template | See Gnosis regex design concept |

### OCRia-nano license note

OCRia-nano-1 weights: modified Open RAIL-M — **restricted for competing OCR/extraction products** without a commercial license.  
**v1 decision:** ship Paddle/Tesseract adapters; keep `FirstPassParser` interface so Nano can plug in later.

---

## 9. Cost and pricing guidance

**Billable unit:** page processed (optional 1.5× for camera/image-only).

| Path | Approx variable COGS |
|---|---|
| T0 / T3 | ₹0.01–0.05 / page |
| T1 + Flash-Lite | ₹0.05–0.20 / page |
| T2 escalated | ₹0.50–2 / page (rare) |

**Suggested India list prices (tune after 2 weeks of metering):**

| Plan | Quota | Price |
|---|---|---|
| Guest | 1 job ≤3 pages | Free |
| Free | 7 lifetime ≤5 pages/job | Free |
| Starter | 100 pages/mo ≤15/job | ₹199/mo |
| Pro | 500 pages/mo ≤30/job | ₹699/mo |
| B2B | Per template usage | ₹1.50–3/page or packs |

Target blended COGS ≤ ₹0.50/page early; ≤ ₹0.20 when Memory hit-rate ≥ 50%.

---

## 10. Default limits (all configurable in DB)

| Tier | Max pages/job | Max file | Quota |
|---|---|---|---|
| Guest | 3 | 5 MB | 1 job / device |
| Free | 5 | 8 MB | 7 lifetime jobs |
| Starter | 15 | 15 MB | plan pages |
| Pro / B2B | 30 | 25 MB | plan pages |

---

## 11. Retention

| Surface | Original file | Extracted data |
|---|---|---|
| B2C default | Delete after successful extract | Keep in history; default 30 days; user option 7/30/90 |
| B2B | Delete after extract (default) | Org `retention_days` |

---

## 12. Success metrics (90 days)

| Metric | Target |
|---|---|
| Pages on T0/T1 (no Pass-B) | ≥ 85% |
| B2B repeat jobs on T3 rules | ≥ 40% |
| Median digital invoice ≤5 pages | &lt; 15s |
| GST golden-set header F1 | ≥ 0.90 |
| GST line-item F1 | ≥ 0.80 |
| Doc-type classification accuracy | ≥ 0.85 |

---

## 13. Risks

| Risk | Mitigation |
|---|---|
| Nano license blocks SaaS use | Adapter + Paddle default |
| Camera / handwriting quality | T2 + confidence UI |
| Solo bandwidth | One worker; phased P0–P6; no microservices sprawl |
| Freemium abuse | Guest fingerprint, rate limits, page caps |
| LLM cost spike | Classify first; rules memory; Flash-Lite default |

---

## 14. Decision log

| Date | Decision | Rationale |
|---|---|---|
| 2026-11-30 | New brand; keep Gnosis as concept/code seed only | Consumer positioning |
| 2026-11-30 | OCRia-style classify-first pipeline | Cost + accuracy |
| 2026-11-30 | No OCRia-nano in prod without license | Legal |
| 2026-11-30 | Guest 1 + auth 7 lifetime | Simple freemium |
| 2026-11-30 | India-only phase 1 | Focus golden set |
| 2026-11-30 | Spec lives in `product-spec/` | Separate from old Gnosis docs |
| 2026-11-30 | Brand locked: **Nunexa**; app in `nunexa/` | User decision |
| 2026-11-30 | Host deferred — local Docker Postgres first | User buys host later |
| 2026-11-30 | **Stage 3 AI frozen** — Gemini Flash-Lite first; secrets outside code; ordered fallback; rules skip AI; worker-only API calls | User freeze |

---

## 15. Related docs

- [EXECUTION-PLAN.md](./EXECUTION-PLAN.md) — build order  
- [ARCHITECTURE.md](./ARCHITECTURE.md) — system design  
- [AI-EXTRACTION-LOCKED.md](./AI-EXTRACTION-LOCKED.md) — **Stage 3 AI freeze**  
- [DATA-MODEL.md](./DATA-MODEL.md) — schema  
- [API-OUTLINE.md](./API-OUTLINE.md) — API  
- [REUSE-FROM-GNOSIS.md](./REUSE-FROM-GNOSIS.md) — reuse map  
