# Nunexa OCR & Extraction Runbook

**Status:** Frozen plan — UI / UAT theme merges must **not** change this path.  
**Locked spec:** [`product-spec/brd/AI-EXTRACTION-LOCKED.md`](../product-spec/brd/AI-EXTRACTION-LOCKED.md)

Use this when changing Studio UI, deploying UAT, or debugging “upload works but data is wrong.”

---

## What never changes (architecture)

| Stage | Where | AI? | Job |
|---|---|---|---|
| **0 Classify** | `apps/worker/app/pipeline.py` | No | doc family, needs_ocr |
| **1 Parse / OCR** | `pipeline.py` + `ocr_provider.py` | No | text / preview_markdown |
| **2 Detect / Memory / T3 rules** | `detect_fields.py`, `memory.py`, `rules_engine.py` | No | field list; rules may skip LLM |
| **3 Structure (field fill)** | `extract.py` + `extractors/*` | **Yes — only here** | JSON fields |

**OCR ≠ LLM.** Tesseract/Paddle read pixels → text. Gemini (Stage 3) only fills a field list from that text.

Control plane (`apps/web`) only uploads, confirms fields, polls, and exports. It never calls OCR or Gemini.

---

## Local OCR providers

| Env | Default | Notes |
|---|---|---|
| `OCR_PROVIDER` | `tesseract` | Needs system Tesseract installed |
| `OCR_PROVIDER=paddle` | optional | Falls back to Tesseract if Paddle missing |

Deskew / contrast: `image_preprocess.py` (EXIF, autocontrast, skew sweep). Handwriting hint → T2 confidence cap.

Empty OCR → job fails with `OCR_EMPTY` (clear message). Do not “fix” empty text with hallucinated fields.

---

## Stage 3 fallback (field fill only)

Ordered chain (one provider at a time):

1. **Gemini Flash-Lite** — requires `GEMINI_API_KEY` in worker env (never in frontend / git)
2. **Heuristic** — local smoke when Gemini unset

Optional later: OpenAI adapter with the same `extract(text, fields)` shape + its own secret.  
Rules/memory hit → **no** AI call.

Model / tokens / `usedFallback` are stored on the job. **Keys are never stored.**

---

## What UI / UAT merges may touch

Safe (does not change OCR plan):

- `apps/web` theme, stickers, layout, chip motion, Business Desk copy
- Export buttons, review UX, guest quota for local testing

Unsafe without an explicit decision-log change:

- Moving OCR into the browser
- Calling Gemini from Next.js routes
- Skipping Stage 0/1
- Parallel multi-provider AI calls
- Storing API keys on Job rows

---

## Local run (web + worker)

```bash
# Terminal A — API + UI
cd nunexa/apps/web && npm run dev -- -p 3000

# Terminal B — OCR + extract
cd nunexa/apps/worker && .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

Align secrets in `nunexa/.env` and `apps/web/.env`:

- `NEXTAUTH_URL` / `WEB_URL` = same origin as the browser (`http://localhost:3000`)
- `WORKER_URL=http://localhost:8000`
- `INTERNAL_JOB_EVENT_SECRET` shared
- Optional: `GEMINI_API_KEY`, `OCR_PROVIDER=tesseract`

Smoke:

1. Digital PDF → parse without OCR → heuristic or Gemini fields  
2. Scan/PNG → Tesseract text → then Stage 3  
3. Blank scan → `OCR_EMPTY`, not fake JSON  

---

## UAT vs main

- **UAT-RJ:** product UI / theme for stakeholder review  
- **main:** extract UX (auto Stage 3 after parse, OCR_EMPTY, heuristic soft-fail)  

Merge keeps **UAT UI** + **main worker extract behavior**. OCR stages stay in the worker; theme CSS cannot alter them.

---

## When accuracy is poor

1. Confirm worker is up (`GET :8000/health`) and `WEB_URL` matches the Next port  
2. Check job `errorCode` (`OCR_EMPTY` vs extract fail vs quota)  
3. Digital PDF preferred for heuristic-only; set `GEMINI_API_KEY` for scans  
4. Do not “fix” OCR by relaxing Stage 3 prompts — fix image quality or OCR provider first  
