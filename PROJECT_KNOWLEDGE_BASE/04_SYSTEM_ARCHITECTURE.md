# 04 — System Architecture

> **Confidence:** High — Verified end-to-end across Next.js routes, backend libraries, FastAPI worker, and PostgreSQL interactions.

---

## 1. Architectural Pattern: Dual-Plane Monorepo on Shared PostgreSQL

Nunexa separates **interactive HTTP control/API responsibilities** (`apps/web`) from **CPU/IO-heavy document processing** (`apps/worker`) around a shared PostgreSQL database and local upload folder (`product-spec/brd/ARCHITECTURE.md:7-25, 121-131`).

```
+-------------------------------------------------------------------+
|  Control Plane: Next.js 15 (apps/web)                             |
|  - React Studio / Documents / Business UI                         |
|  - NextAuth JWT Auth + Organization Scoping                       |
|  - Quota & Razorpay Billing                                       |
|  - Public API /api/v1/* + Rate Limiter + Webhook Dispatcher       |
|  - Cron/Internal API (/api/internal/ops, /api/internal/job-events)|
+------------------------------+------------------------------------+
                               |
          +--------------------+--------------------+
          | Writes Job + file                       | Best-effort HTTP trigger
          ▼                                         ▼
+-------------------+   Shared FS (.tmp)   +------------------------+
| PostgreSQL 16     |<-------------------->| Processing Plane:      |
| (Prisma + raw SQL)|  2s poll SKIP LOCKED | FastAPI Worker (Python)|
+-------------------+                      | - Stage 0/1: PyMuPDF/  |
          ▲                                |   Pillow/Tesseract     |
          | HTTP POST /api/internal/       | - Stage 2: Detect/Mem  |
          +--------- job-events -----------| - Stage 3: T3/Gemini   |
                                           +------------------------+
```

---

## 2. Pipeline Execution Stages

### Stage 0 & Stage 1 — Classify & Pass-A Parse (`apps/worker/app/pipeline.py`)
1. Worker claims a `queued` job atomically via `UPDATE "Job" SET status='processing', stage='classifying' ... FOR UPDATE SKIP LOCKED` (`apps/worker/app/db.py:35-53`), then sets `stage='parsing'` (`main.py:97`).
2. **Images** (`pipeline.py:53-100`):
   - Runs `preprocess_image_bytes` (`image_preprocess.py:14-53`): EXIF transpose → RGB conversion → `autocontrast` → `1.15×` contrast → projection-variance skew sweep (`-12°..+12°`, rotates if `0.8° <= |angle| <= 15°`).
   - Runs `_ocr_image_bytes` via `pytesseract` (if system Tesseract is installed; otherwise records `"[OCR unavailable: ...]"`, `ocr_engine="none"`).
   - Evaluates `detect_handwriting_hint` (`image_preprocess.py:91-99`): `<20` chars or `>55%` tokens length `<=2` flags `handwriting_suspected=True`, setting `pipeline_tier="T2"` and `max_confidence_cap=0.65` (else `T1`, `0.95`).
   - Sets `source_type="camera_capture"` **only if `"camera"` is in filename** (`pipeline.py:67`), applying `1.5×` `billable_pages` multiplier (`math.ceil(1 * 1.5) = 2`).
3. **PDFs** (`pipeline.py:105-186`):
   - Opens via PyMuPDF (`fitz.open`). For each page: extracts native text (`page.get_text("text")`).
   - If `len(text.strip()) < 50`, marks `needs_ocr=True`, `pipeline_tier="T1"`, renders `Matrix(2, 2)` PNG, and passes to Tesseract. Otherwise marks `needs_ocr=False`, `pipeline_tier="T0"`.
   - Sets `source_type` to `pdf_digital` (0 OCR pages), `pdf_scanned` (all OCR pages), or `pdf_mixed`.
   - Computes `billable_pages = len(pages_out)`.
   - **Known Gap:** `doc_type` is hardcoded `"unknown"` (`0.0` confidence), and block/bbox structure (`ParsedDocument`) is not generated—only concatenated `preview_markdown`.

### Stage 2 — Field Detection & Branching (`apps/worker/app/main.py:99-140`)
1. `detect_fields(preview_markdown)` (`detect_fields.py:34-77`) scans regexes across ~20 Indian invoice/PO/KYC labels and fills fallback generic fields if `<2` matched.
2. `_merge_template_fields` (`main.py:42-81`) overlays `Template.fieldsJson` requiredness, types, and descriptions if `job.templateId` is set.
3. **Branch decision** (`_has_selected_fields`):
   - **B2B / Pre-selected (`selectedFieldsJson` non-empty):** Transitions job to `queued_extract`, immediately calls `db.claim_job(job_id, "queued_extract")` and runs `_process_extract` inline.
   - **B2C Interactive (`selectedFieldsJson` empty):** Sets status `awaiting_selection`, fires `extraction.review_required` event to `/api/internal/job-events`, and waits for `POST /api/jobs/[id]/confirm` or `/api/v1/extractions/[id]/confirm-fields`.

### Stage 3 — Structure: T3 Rules → AI Fallback Chain (`apps/worker/app/extract.py`)
1. Computes 32-char SHA-256 `fingerprint` from label prefixes in `preview_markdown` (`fingerprint.py:8-39`).
2. Loads `template_rules` from `Template.extractionRulesJson` and looks up `DocumentMemory` (`memory.py:11-39`). **Note:** If memory has `rulesJson`, it **replaces** `template_rules` (`extract.py:56-58`).
3. **T3 Rules Attempt (`rules_engine.py:12-48`):** Runs `apply_rules` across regexes. If **every** required field extracts non-empty, updates `DocumentMemory.successCount` and returns `llmModelUsed="rules:regex-v1"`, `tokens_in=0`, `tokens_out=0` without calling any LLM.
4. **LLM / Heuristic Chain (`extractors/chain.py:16-39`):**
   - Iterates `EXTRACTOR_FALLBACK_CHAIN` (default `gemini-flash-lite,heuristic`).
   - Skips `gemini-flash-lite` if `GEMINI_API_KEY` is unset; always guarantees at least `HeuristicExtractor`.
   - `FallbackChain.extract` (`types.py:40-78`) calls providers strictly **one at a time**, advancing on exception or empty JSON. Sets `usedFallback = (i > 0)`.
5. Post-processes custom field attempts, runs `generate_rules_from_extraction` to seed/update `DocumentMemory`, caps confidence scores if handwriting was detected (`main.py:199-206`), deletes the original file (`_delete_original`), and notifies `/api/internal/job-events`.

### Stage 4 — Delivery, Metering & Ops
- `POST /api/internal/job-events` (`internal/job-events/route.ts`) enforces idempotent `UsageLedger` creation (1 row per `jobId`), calls `consumePages`, sets `Job.retentionUntil` (`Organization.retentionDays`, default 90), and dispatches webhooks synchronously (`webhooks.ts:18-88`).
- `POST|GET /api/internal/ops` (`internal/ops/route.ts`) sweeps stuck jobs older than `STUCK_JOB_MINUTES` (default 30m) and purges extracted fields past `retentionUntil` (leaving the `Job` shell + `AuditLog`).

---

## 3. Queue & Concurrency Mechanics

- **Dual Trigger (Push + Poll):** Web APIs execute a non-awaited fire-and-forget `fetch('${WORKER_URL}/jobs/${id}/process', { method: 'POST' })`. Simultaneously, the worker runs `_poll_loop` (`main.py:261-277`) every 2 seconds calling `claim_next_queued()` and `claim_next_extract()` using Postgres `FOR UPDATE SKIP LOCKED`.
- **Single-Threaded Poll Loop Bottleneck:** `_poll_loop` runs `_process_parse` and `_process_extract` inside `await asyncio.to_thread(...)` **serially per loop iteration**, waiting until a job finishes before claiming the next queued job! Concurrent parallelism only occurs if the Next.js push trigger triggers FastAPI `BackgroundTasks` concurrently.

---

## 4. Storage Topology Gap

| Environment | Upload Writer (`storage.ts`) | Worker Reader (`pipeline.py`) | Viability |
|---|---|---|---|
| **Single Host / Local Dev** | `./.tmp/uploads/{jobId}/{file}` relative to `nunexa/` | Reads same `./.tmp/uploads/{jobId}/{file}` | Works [Verified] |
| **Netlify + Separate Worker** | Writes into ephemeral Netlify serverless `/tmp` | Separate host cannot see Netlify `/tmp`! | **Broken** [Inferred/Verified] |
| **Neon Buckets (`neon.ts`)** | Declared (`buckets: { uploads }`), not imported | Not implemented | **Inactive** [Verified] |
