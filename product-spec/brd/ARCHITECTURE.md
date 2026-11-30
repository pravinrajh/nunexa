# Architecture

Companion to [BRD.md](./BRD.md). Solo-operable; OCRia/LiteParse-inspired routing.

---

## 1. High-level

```
┌──────────────────────────────────────────────────────────┐
│  Next.js (control plane)                                 │
│  B2C UI · B2B dashboard · Auth · Billing · REST /v1      │
└─────────────────────────┬────────────────────────────────┘
                          │ enqueue job_id
┌─────────────────────────▼────────────────────────────────┐
│  PostgreSQL   │  Queue (DB table or Redis)  │  R2/S3 TTL │
└─────────────────────────┬────────────────────────────────┘
                          │
┌─────────────────────────▼────────────────────────────────┐
│  Python worker                                           │
│  Classify → Parse Pass-A → Detect → Rules|LLM → Notify   │
└──────────────────────────────────────────────────────────┘
```

**One engine** serves B2C and B2B. Only entry UX and auth differ.

---

## 2. Pipeline stages

### Stage 0 — Classify (mandatory)
Inspired by LiteParse `is_complex`:

- Per page: `needs_ocr`, `reasons[]`, layout signals  
- Document: `source_type`, guessed `doc_type`, `ocr_page_count`  
- Output: `DocumentProfile` + `PageProfiles[]`  
- Use for: routing, cost estimate, Memory fingerprint inputs  

### Stage 1 — Parse (Pass-A)
- T0 pages: native PDF text only  
- T1 pages: OCR (Paddle / configured backend) + merge  
- Produce: markdown, plain text, blocks (`heading|paragraph|table|figure|...`), bboxes when available  
- Mixed pages: prefer masking digital text regions (LiteParse behavior) when adapter supports it  

### Stage 2 — Detect / map
- B2C: auto-detect field candidates from labels/blocks  
- B2B: load published template schema  
- Lookup Document Memory by fingerprint → candidate rules (T3)  

### Stage 3 — Structure
```
if rules cover required fields → T3
else primary LLM (Flash-Lite)
  if low confidence / missing required → fallback model chain
validate → confidence map
```

### Stage 4 — Deliver
- Persist result; webhook; exports  
- Delete original object  
- Update Memory / rule candidates  

---

## 3. Adapter interfaces (keep swappable)

```text
FirstPassParser
  is_complex(file) -> PageComplexity[]
  parse(file, page_plan) -> ParsedDocument

OcrBackend
  recognize(image) -> OcrResult

FieldExtractor   # FROZEN — see AI-EXTRACTION-LOCKED.md
  extract(text, fields, instruction?) -> ExtractResult
  # Only Stage 3. Worker-only secrets. Ordered fallback chain.

RulesEngine
  apply(text, rules) -> PartialExtraction
  # If rules cover required fields → never call AI

Storage
  put / get / delete with TTL

Notifier
  webhook_hmac(url, payload, secret)
```

**Pass-A implementations:**
- `LiteParsePaddleAdapter` — default production  
- `LiteParseOcriaNanoAdapter` — gated; license required for competing SaaS  
- `TesseractFallbackAdapter` — emergency  

**Stage 3 AI (locked):**
- `GeminiFlashLiteExtractor` — primary (`GEMINI_API_KEY`)  
- Additional vendors — same `extract(text, fields)` + own secret  
- `FallbackChain` — one provider at a time; job stores provider/model/tokens/usedFallback, never the key  

---

## 4. Tier assignment (pseudocode)

```
for each page:
  if memory_rules_match(document_fingerprint) and page simple:
    tier = T3  # may still parse text cheaply
  elif not page.needs_ocr and not page.layout.is_complex:
    tier = T0
  elif page.reasons has handwriting_suspected or severe degrade:
    tier = T2
  else:
    tier = T1

# After T1 extract, if confidence < threshold on required fields:
#   re-run those pages/fields on T2 once
```

---

## 5. Control plane vs processing plane

| Control plane (Next.js) | Processing plane (Python) |
|---|---|
| Auth, orgs, plans | Classify, OCR, parse |
| Templates, API keys | Rules, LLM calls |
| Billing, audit UI | Validation, webhooks send |
| Job create + poll API | Job status updates |

Do not run PaddleOCR inside the Next.js request path.

---

## 6. Queue

**v1:** `Job` row `status=queued`; worker polls `FOR UPDATE SKIP LOCKED` every N seconds.  
**Later:** Redis + RQ/Celery when concurrency needs it.

Job states: `queued → classifying → parsing → extracting → completed | failed | review_required`

---

## 7. Storage & retention

- Upload to R2/S3 under `originals/{job_id}`  
- After successful extract: `delete` original; set `original_deleted_at`  
- Optional short-lived `parsed/{job_id}` artifacts  
- Extracted JSON lives in Postgres until `retention_until`  

---

## 8. Security

- API keys: show once; store hash + prefix  
- Webhooks: HMAC-SHA256 signature header  
- Authz: all queries scoped by `organizationId`  
- File validation: magic-byte sniff + size/page caps  
- No secrets in frontend env  

---

## 9. Observability (minimum)

Log per job: classification summary, tier mix, model used, tokens, latency ms, fallback boolean.  
Dashboard later aggregates from `UsageLedger` + job columns.

---

## 10. Deploy topology

| Service | Image | Notes |
|---|---|---|
| web | Node 20 Alpine | Next standalone |
| worker | Python 3.11+ | PaddleOCR deps; CPU OK for v1 |
| postgres | Managed | Railway/Fly/Neon |
| redis | Optional | After scale pain |

Single region India-adjacent if available (Singapore often fine for India latency).
