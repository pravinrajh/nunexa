# Phase 4 — Extraction Intelligence Design

> **Status:** Accepted for implementation (2026-12-02)  
> **Constraint:** Preserve `AI-EXTRACTION-LOCKED.md` — Stages 0–2 never call LLMs; Stage 3 only via `FieldExtractor`.

---

## 1. Baseline → After Phase 4 (measured)

| Metric / Fact | Baseline (Step 0) | After Phase 4 |
|---|---|---|
| Web regression | 66/66 pass | 66/66 pass |
| Worker regression | 14/14 pass | **37/37 pass** |
| Golden GST header F1 | 1.000 (script-local classifier) | **1.000** (production `guess_doc_family`) |
| Doc-type accuracy (fixtures) | 1.000 script-local | **1.000** production classifier |
| Line-item F1 (GST fixture) | n/a | **1.000** heuristic |
| Worker `doc_type` | Hardcoded `"unknown"` | Multi-signal `classify.py` |
| Gemini SDK | `google-generativeai` only | Dual-path `google-genai` + legacy |
| Document Memory | Overwrite; dead `failCount` | Merge + failCount + quarantine |
| Domain validation | Absent | `validation.py` (format/arithmetic) |
| OCR | Inline Tesseract | `ocr_provider.py` modular |

**Limitation:** Golden set = 3 synthetic text fixtures. Do not treat F1 as calibrated population accuracy.

---

## 2. Pipeline stages (unchanged boundaries)

| Stage | Module(s) | AI? |
|---|---|---|
| 0 Classify | `classify.py` (new) | No |
| 1 Parse / OCR | `pipeline.py`, `ocr_provider.py`, `image_preprocess.py` | No |
| 1b Layout / tables | `document_model.py`, `line_items.py` | No |
| 2 Detect fields | `detect_fields.py` | No |
| T3 Rules / Memory | `rules_engine.py`, `memory.py`, `extract.py` | No |
| 3 Structure | `extractors/*` | Yes |
| 3b Validate + confidence | `validation.py`, `confidence.py` | No |

---

## 3. Document type taxonomy

Specific types (stored on classification):

`gst_invoice`, `invoice_generic`, `receipt`, `purchase_order`, `kyc_pan`, `kyc_aadhaar`, `business_document`, `general`, `unknown`

Families for rules/golden profiles: `invoice`, `po`, `kyc`, `receipt`, `general`, `unknown`

Classification is multi-signal weighted evidence (labels, identifiers, layout cues). Single weak keywords never produce high confidence. Uncertain → `unknown` with low confidence.

---

## 4. OCR provider abstraction

- Primary: Tesseract via Pillow (`TesseractOcrProvider`)
- Optional: PaddleOCR behind `OCR_PROVIDER=paddle` only when installed and benchmarks justify it
- Default remains Tesseract — no blind replacement

---

## 5. Document Memory rule hierarchy

1. Published template `extractionRulesJson` (never overridden by memory)
2. Template-scoped Document Memory (same `templateId`)
3. Org Document Memory (`templateId` null)
4. General heuristics
5. Stage 3 LLM / heuristic chain

Memory updates **merge** by field key; incomplete learning cannot destroy existing rules. `failCount` increments on rule miss that falls through to LLM; quarantine when `failCount >= MEMORY_FAIL_QUARANTINE` (default 5) and success ratio is poor.

---

## 6. Confidence methodology (evidence-aware, not calibrated probability)

| Source | Base score | Adjustments |
|---|---|---|
| Validated regex rule | 0.90–0.94 | −0.05 if validation soft-fails |
| Heuristic | 0.55–0.70 | −0.1 if ambiguous |
| LLM (self-reported) | capped at 0.85 | ignored if unsupported; −0.15 if validation fails |
| OCR handwriting / T2 | apply page `max_confidence_cap` | |

Thresholds: high ≥ 0.85, medium ≥ 0.65, low ≥ 0.40, review < 0.40.  
**Not** claimed as calibrated probabilities.

---

## 7. Anti-hallucination

LLM prompts instruct: never invent GSTIN/PAN/dates/amounts; use `null` for missing; return only requested keys. Post-process: drop unknown keys; type-coerce safely; run validators without inventing totals.

---

## 8. Out of scope for Phase 4 (Phase 5+)

- Full human-review UI (evidence fields prepared only)
- GPU OCR fleet / unbounded worker parallelism
- Official GSTIN/PAN government verification APIs
- Replacing Tesseract without measured PaddleOCR win on labelled scans
