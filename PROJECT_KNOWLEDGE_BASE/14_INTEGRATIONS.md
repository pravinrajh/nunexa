# 14 — External & Internal Integrations

> **Confidence:** High — Verified from integration modules (`gemini_flash_lite.py`, `billing.ts`, `webhooks.ts`, `pipeline.py`, `pages.yml`, `netlify.toml`, `neon.ts`).

---

## 1. Integration Matrix

| Integration | Direction | Purpose | Implementation Location | Status & Readiness |
|---|---|---|---|---|
| **Google Gemini (`gemini-2.5-flash-lite`)** | Worker → Google AI | Primary Stage 3 structured JSON extraction | `apps/worker/app/extractors/gemini_flash_lite.py` | Implemented (`google-generativeai==0.8.4` legacy SDK); gracefully skipped if `GEMINI_API_KEY` unset |
| **OpenAI (`gpt-4o-mini`)** | Worker → OpenAI | Secondary Stage 3 LLM fallback | `.env.example:23`, `AI-EXTRACTION-LOCKED.md:91` | **Not implemented** (only `gemini-flash-lite` + `heuristic` exist in `chain.py`) |
| **Tesseract OCR** | Worker → Local CLI | Stage 1 OCR on scanned PDFs & images | `apps/worker/app/pipeline.py:33-44` (`pytesseract`) | Implemented as optional wrapper; degrades to `"[OCR unavailable]"` if binary absent |
| **PaddleOCR / LiteParse** | Planned Worker | Production Stage 0/1 parser (`BRD.md:202`) | Mentioned in docs only | **Not implemented / not in `requirements.txt`** |
| **Razorpay** | Web ↔ Razorpay | INR checkout orders, Checkout.js UI, capture webhook | `apps/web/src/backend/billing.ts`, `settings-panel.tsx:183-214`, `billing/razorpay/webhook/route.ts` | Implemented with local test fallback; webhook signature check vulnerable if secret unset |
| **Customer B2B Webhooks** | Web → Customer URL | Push `completed` / `failed` / `review_required` HMAC-SHA256 events | `apps/web/src/backend/webhooks.ts` | Implemented (1 synchronous attempt, 10s timeout, no retry queue, no SSRF protection) |
| **Worker ↔ Web Internal Callback** | Worker → Web (`POST /api/internal/job-events`) | Trigger usage ledger, page decrement, retention date & webhooks | `apps/worker/app/notify.py`, `apps/web/src/app/api/internal/job-events/route.ts` | Implemented via `X-Internal-Secret`; no retry on transient web outage |
| **Web → Worker Push Trigger** | Web → Worker (`POST /jobs/{id}/process`) | Reduce polling latency after upload/confirm | `apps/web/src/app/api/jobs/route.ts:121`, `confirm/route.ts:98`, `v1/extractions/route.ts:105` | Best-effort fire-and-forget; backed up by 2s DB poll loop |
| **GitHub Pages** | GitHub Actions → `gh-pages` | Static showcase (`site/`) | `.github/workflows/pages.yml` | Active on push to `main` |
| **Netlify & Neon Buckets** | Config artifacts | Single-site Next.js host / private bucket declaration | `netlify.toml`, `neon.ts` | Partial/Inactive (`netlify.toml` valid for build, **incompatible with local-disk worker**; `neon.ts` unused) |

---

## 2. Integration Contracts & Failure Handling Details

### Gemini Flash-Lite (`gemini_flash_lite.py`)
- **Contract:** Accepts `text[:120000]`, `fields`, `instruction`; requests JSON (`temperature: 0.1`, `response_mime_type: "application/json"` with fallback `generate_content_async(prompt)` if SDK throws `TypeError`).
- **Output Parsing:** Strips optional ```` ```json ```` fences and asserts `isinstance(data, dict)`. Extracts `usage_metadata.prompt_token_count` / `candidates_token_count`.
- **Gap:** Calls global `genai.configure(api_key=self._api_key)` inside `extract()`, truncates document text silently at 120k chars with no chunking, and sets no explicit HTTP timeout.

### Razorpay (`billing.ts` & `settings-panel.tsx`)
- **Order Create:** Calls `https://api.razorpay.com/v1/orders` with Basic Auth (`key_id:key_secret`), currency `"INR"`, `amount` in paise (`49900`, `199900`, `999900`).
- **Checkout Confirm:** Verifies `HMAC_SHA256(RAZORPAY_KEY_SECRET, "${orderId}|${paymentId}")` using `timingSafeEqual`.
- **Webhook (`razorpay/webhook/route.ts`):** Handles `payment.captured` and `order.paid` via `X-Razorpay-Signature`. **Critical flaw:** verification skipped if `RAZORPAY_WEBHOOK_SECRET` is empty!

### Outbound Customer Webhooks (`webhooks.ts`)
- **Headers:** `Content-Type: application/json`, `X-Timestamp: <unix_sec>`, `User-Agent: Nunexa-Webhooks/1.0`, `X-Signature: sha256=<hex>` (if `secret` present).
- **Signing Formula:** `HMAC-SHA256(secret, "${timestamp}.${rawBody}")`.
- **Gap:** `webhookOverrideUrl` (`POST /api/v1/extractions`) sends unsigned webhook (`secret: null`), and failure (`code = 0` or `5xx`) is never retried despite spec calling for 3 retries (`EXECUTION-PLAN.md:180`).
