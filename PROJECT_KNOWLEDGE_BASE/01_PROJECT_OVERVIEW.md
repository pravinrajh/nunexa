# 01 — Project Overview

> **Confidence:** High — Verified across `README.md`, `BUILD-PLAN.md`, `product-spec/brd/*`, git log (`3825610`..`3a84638`), and full application source code.

---

## 1. Executive Summary

**Nunexa** is an India-first, multi-tenant document extraction platform built around a single classify-first extraction engine serving two user segments (`product-spec/brd/BRD.md:14-31`):
- **B2C Studio & Document Shelf:** Consumers and guests drop/photograph PDFs or images (GST invoices, generic invoices, receipts, purchase orders, KYC cards), inspect extracted preview text, select or add desired fields, and export clean structured data (Excel `.xlsx`, CSV, Word `.doc`, JSON).
- **B2B API & Schema Desk:** Businesses define and publish immutable extraction schemas (`Template`), manage API keys (`nx_live_…`), integrate via async/wait REST endpoints (`/api/v1/extractions`), receive HMAC-SHA256 signed webhooks, monitor per-template usage & INR COGS estimates, and purchase page packs (Razorpay).

---

## 2. Core Problem & Differentiation

Generic PDF converters dump unstructured text or pay expensive multimodal LLM vision fees on every page. Nunexa implements an **OCRia / LiteParse-inspired tiered routing strategy** (`product-spec/brd/BRD.md:27-30`, `ARCHITECTURE.md:28-62`):
1. **Stage 0 (Classify):** Inspect each page before calling OCR or AI (`needs_ocr`, `reasons`, `pipeline_tier`).
2. **Stage 1 (Parse Pass-A):** Use zero-cost native text (`PyMuPDF`) on digital PDFs; run OCR (`pytesseract` after Pillow contrast/deskew preprocessing) only on pages needing OCR.
3. **Stage 2 (Detect & Memory Lookup):** Detect candidate fields via regex heuristics (`detect_fields.py`), compute a layout label fingerprint (`fingerprint.py`), and look up learned rules (`DocumentMemory`).
4. **Stage 3 (Structure):** Attempt zero-AI regex extraction (`T3` via `rules_engine.py`) when template/memory rules cover required fields; only fall back to the ordered AI chain (`GeminiFlashLiteExtractor` → `HeuristicExtractor`), then auto-learn regex rules for future documents of the same vendor layout.

---

## 3. Scope Boundaries (v1)

### In Scope (Implemented or Partially Implemented)
- Digital PDFs (`pdf_digital`), scanned PDFs (`pdf_scanned`), mixed PDFs (`pdf_mixed`), image uploads, and mobile `capture="environment"` camera scans.
- India-first starter templates & heuristics: GST Invoice (GSTIN, CGST, SGST, IGST, taxable value, total), Purchase Order, Receipt, KYC (PAN, Aadhaar, DOB, address).
- Guest 1-try cookie quota + Authenticated 7 lifetime free jobs + Prepaid page packs (`Starter`, `Pro`, `B2B`) with `1.5×` camera multiplier.
- B2B REST API `/api/v1/*`, rate limiting (`60 req/min`), HMAC webhooks, usage ledger, stuck-job sweeper, retention purge, and golden-set scoring.

### Explicit Non-Goals (BRD §2, `product-spec/brd/BRD.md:41-47`)
- Chart-to-table extraction.
- Training custom foundation OCR models.
- 100% handwriting accuracy guarantee (escalates to `T2` + confidence capping).
- Shipping `OCRia-nano` weights in production without a commercial license (Open RAIL-M restriction).
- Multi-country tax localization outside India.

---

## 4. Planned Spec vs. Current Implementation Reality

| Capability | Spec (`product-spec/brd/`) | Actual Code State (`main` @ `3a84638`) | Status |
|---|---|---|---|
| **Foundation Auth & Orgs** | Multi-tenant User + Org + Membership | `signup` creates 1 User + 1 Org (`admin`); no team invites UI/API yet | Partial [Verified] |
| **Stage 0 Classify** | `DocumentProfile` + `doc_type` + `fingerprint` + blocks | Per-page `needs_ocr`, `reasons`, `pipeline_tier` work; **`doc_type` is hardcoded `"unknown"`** and blocks/bboxes absent | Partial [Verified] |
| **Stage 1 Pass-A OCR** | LiteParse + PaddleOCR + Tesseract fallback | PyMuPDF + Pillow + Tesseract (`pytesseract`) only; **no LiteParse or PaddleOCR** | Gap [Verified] |
| **Stage 2 Field Detect** | Heuristic field detection + B2C picker + custom field log | Implemented cleanly in `detect_fields.py` & `extract-panel.tsx` | Implemented [Verified] |
| **Stage 3 AI & Fallback** | Gemini 2.5 Flash-Lite primary + `gpt-4o-mini` fallback + Heuristic | Gemini Flash-Lite + Heuristic implemented; **OpenAI adapter missing** | Partial [Verified] |
| **T3 Document Memory** | Fingerprint + rules engine skip LLM on repeat layouts | Implemented in `fingerprint.py`, `rules_engine.py`, `memory.py` (with rule-overwrite bug noted in §18) | Implemented w/ bugs [Verified] |
| **Exports** | JSON, CSV, XLSX, DOCX | JSON, CSV, XLSX, and **HTML-packaged `.doc`** (not true `.docx`) | Partial [Verified] |
| **B2B Templates** | Multi-template, immutable publish, sample picker, per-template model | Multi-template & publish lock work; no sample picker in template tab, no v2 clone, per-template model unused | Partial [Verified] |
| **B2B API & Webhooks** | Keys, `/v1/extractions`, `/v1/webhooks` (3 retries), `/v1/usage` | Keys, extractions (`Prefer: wait`), usage, HMAC webhooks work; **1-shot webhook delivery (no retries)**; `/v1/templates/[id]/*` missing | Partial [Verified] |
| **Billing & Quotas** | PlanLimit enforcement, Razorpay checkout & webhooks | Plans, Razorpay test/live checkout & webhook routes exist; **maxPagesPerJob/maxFileBytes from PlanLimit not enforced** | Partial w/ bugs [Verified] |
| **Golden Set & Hardening** | Header F1 ≥ 0.90, Line-item F1 ≥ 0.80, Doc-type ≥ 0.85, Ops crons | Synthetic text golden set achieves 1.00 header F1; **line-item F1 unimplemented**; ops endpoints + magic-byte sniff built | Partial [Verified] |
| **Production Storage / Host** | R2/S3 with TTL + separate web & worker hosts | Local disk `./.tmp/uploads` only; `neon.ts` unused; `netlify.toml` incompatible with local-disk worker handoff | Gap [Verified] |
