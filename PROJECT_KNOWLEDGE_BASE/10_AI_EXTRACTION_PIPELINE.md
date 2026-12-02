# 10 — AI Extraction Pipeline

> **Last Updated:** 2026-12-02 (Phase 4)  
> **Constraint:** [`product-spec/brd/AI-EXTRACTION-LOCKED.md`](../product-spec/brd/AI-EXTRACTION-LOCKED.md) — Stages 0–2 never call LLMs.

---

## Pipeline stages

| Stage | Module(s) | AI? | Role |
|---|---|---|---|
| 0 Classify | `apps/worker/app/classify.py` | No | Multi-signal `doc_type` / `doc_family` + evidence |
| 1 Parse / OCR | `pipeline.py`, `ocr_provider.py`, `image_preprocess.py` | No | PDF text / scanned OCR / image preprocess |
| 1b Layout | `document_model.py`, `line_items.py` | No | Blocks, bboxes, heuristic line items |
| 2 Detect | `detect_fields.py` | No | Label/synonym field candidates |
| T3 Rules | `rules_engine.py`, `memory.py`, `extract.py` | No | Template → memory hierarchy |
| 3 Structure | `extractors/*`, `prompts.py` | Yes | Gemini (or heuristic) structured JSON |
| 3b Validate | `validation.py`, `confidence.py` | No | Indian format/math checks + evidence scores |

Design detail: [`PHASE4_EXTRACTION_DESIGN.md`](./PHASE4_EXTRACTION_DESIGN.md).

---

## Classification

- Types: `gst_invoice`, `invoice_generic`, `receipt`, `purchase_order`, `kyc_pan`, `kyc_aadhaar`, `business_document`, `general`, `unknown`
- Families: `invoice`, `po`, `kyc`, `receipt`, `general`, `unknown`
- Multi-signal weighted evidence; single weak keyword cannot claim high confidence
- Stored on `Job.classificationJson` with `doc_type_confidence`, `uncertain`, `evidence`

---

## OCR

- Default: Tesseract via `TesseractOcrProvider` (`OCR_PROVIDER=tesseract`)
- Optional: PaddleOCR behind `OCR_PROVIDER=paddle` **only if installed** — not a blind replacement
- Preprocess: EXIF transpose, autocontrast, mild contrast, selective deskew (`image_preprocess.py`)

---

## Stage 3 LLM

- Model from `GEMINI_MODEL` (default `gemini-2.5-flash-lite`)
- SDK: prefer `google-genai`; legacy `google-generativeai` retained (`GEMINI_SDK=auto|google-genai|legacy`)
- Prompts in `prompts.py` — anti-hallucination; null for missing; selected fields only
- Post-process: drop unknown keys; type coerce; validate; evidence-aware confidence (not calibrated probability)
- Fallback chain: `EXTRACTOR_FALLBACK_CHAIN` (default `gemini-flash-lite,heuristic`) — one provider at a time; bounded Gemini retries (`GEMINI_MAX_RETRIES`)

---

## Review readiness

`confidenceJson` may include `_validation`, `_field_evidence`, `_line_items`, `_extraction_method` for future human review UI. Original `extractedJson` remains the API field contract.
