# 08 — Module Documentation

> **Confidence:** High — Every major and secondary module audited from frontend UI through API routes, backend services, worker pipeline, and DB models.

---

## 1. Auth & Tenant Onboarding Module
- **Business Purpose:** Account signup, credential login, single-org creation, and JWT session enrichment (`organizationId`, `role`).
- **User Journey:** Click `Sign in` → switch between Sign in / Sign up in `AuthDialog` (`page.tsx:226-367`) → optional Company field → auto signs in after signup.
- **Screens & Components:** `AuthProvider` (`auth-provider.tsx`), `AuthDialog` (`page.tsx:226-367`).
- **API Endpoints:** `POST /api/auth/signup`, NextAuth `GET|POST /api/auth/[...nextauth]`.
- **Database Tables:** `User`, `Organization`, `OrganizationMember`, `AuditLog`.
- **Business & Validation Rules:** Email lowercased + simple regex; password ≥ 8 chars; `bcrypt` cost 12 (`signup/route.ts:22-41`). `orgName` defaults to `<name>'s Organization` or `My Organization`.
- **Known Limitations:** No password reset / forgot password, no email verification, no team member invite/remove UI, no non-atomic rollback if `signup` fails midway (`signup/route.ts:42-63`).

---

## 2. B2C Studio & Document Shelf Module
- **Business Purpose:** Self-serve file/camera extraction for consumers & guests, interactive field selection, export, and extracted result history.
- **User Journey:** Choose document type card → upload or snap camera photo → wait for preview + auto-detected fields → toggle checkboxes / add custom field → extract → download Excel/CSV/Word/JSON.
- **Screens & Components:** `StudioHero` (`page.tsx:117-139`), `ExtractPanel` (`view="studio"` & `view="library"`), `WorkSheet`, `DocumentShelf`, `QuotaNote`, `ConfidenceBadge` (`extract-panel.tsx`).
- **API Endpoints:** `GET|POST /api/jobs`, `GET /api/jobs/[id]`, `POST /api/jobs/[id]/confirm`, `GET /api/jobs/[id]/export`.
- **Database Tables:** `Job`, `GuestSession`, `User`, `Organization` (`"Guest Pool"` for guests), `Template` (optional).
- **Known Limitations:**
  - Tool selector cards (`gst`, `invoice`, `receipt`, `po`, `kyc`) are **cosmetic only**—not sent to API (`extract-panel.tsx:157-161`).
  - No search, filtering, pagination (`take: 30` hardcoded), or delete action in Document Shelf.
  - Critical IDOR on `/api/jobs/[id]*` (`route.ts:20-25`, `confirm/route.ts:12-16`, `export/route.ts:15-18`).
  - No UI for `Organization.retentionDays` (7/30/90 selector required by BRD US-C09).
  - Unauthenticated guest mounts fire unnecessary `GET /api/jobs` and `GET /api/templates?seed=1` yielding 401s.

---

## 3. Worker Classification, Parse & Preprocessing Module (Stage 0–1)
- **Business Purpose:** Inspect PDFs/images locally without AI spend, apply image deskew/contrast, OCR scanned pages, calculate billable pages, and produce preview markdown.
- **Files:** `apps/worker/app/main.py`, `db.py`, `pipeline.py`, `image_preprocess.py`.
- **Business Rules:**
  - PDF page `< 50` stripped chars -> `needs_ocr=True`, `T1`, rasterize `2×` & Tesseract; else `T0` native PyMuPDF (`pipeline.py:114-145`).
  - Image -> Pillow EXIF transpose + autocontrast + `1.15×` contrast + skew sweep (`±12°`) -> Tesseract -> `detect_handwriting_hint` (`<20` chars or `>55%` tokens ≤2 chars -> `T2`, `max_confidence_cap=0.65`).
  - Billable pages: PDF = `page_count`; image = `ceil(1 * 1.5) = 2` **only when `"camera"` in filename**.
- **Known Limitations:**
  - `doc_type` hardcoded `"unknown"` (`pipeline.py:68, 168`).
  - LiteParse and PaddleOCR absent (`pytesseract` only; if system Tesseract missing, silently embeds `[OCR unavailable: ...]`).
  - PDFs never run handwriting detection or T2 escalation; no bounding boxes or layout blocks persisted.

---

## 4. Field Detection, Rules Engine & Document Memory Module (Stage 2 & T3)
- **Business Purpose:** Reduce Stage 3 LLM costs and latency via heuristic label detection, structural fingerprinting, and self-learning regex extraction.
- **Files:** `apps/worker/app/detect_fields.py`, `fingerprint.py`, `rules_engine.py`, `memory.py`, `extract.py`.
- **Database Tables:** `DocumentMemory`, `Template`, `Job`.
- **Business Rules:**
  - `detect_fields`: regex scan over 20 Indian label patterns; pads generic fields if `<2` found.
  - `compute_fingerprint`: SHA-256[:32] of up to 24 unique label prefixes (left of `:`).
  - T3 priority: lookup `DocumentMemory`; if present, **replaces** template starter rules (`extract.py:53-58`). If `apply_rules` satisfies all required fields (`0.92` confidence each), skips LLM (`llmModelUsed="rules:regex-v1"`).
  - Post-AI learning: `generate_rules_from_extraction` builds `re.escape(label) + r"\s*[:\-]?\s*(.+?)(?:\s*$|\n)"` and overwrites `DocumentMemory.rulesJson`.
- **Known Limitations:**
  - Overwriting template/previous rules with partial newly-learned rules degrades memory over time.
  - `DocumentMemory.failCount` is never incremented anywhere (`memory.py:80-87` dead branch).
  - `rules_engine.py` uses inline label regexes unsuitable for multi-column invoices or multi-row line-item tables.

---

## 5. Stage 3 AI Extraction & Fallback Chain Module
- **Business Purpose:** Execute structured field extraction when T3 rules miss, respecting `AI-EXTRACTION-LOCKED.md` boundaries.
- **Files:** `apps/worker/app/extract.py`, `extractors/types.py`, `chain.py`, `gemini_flash_lite.py`, `heuristic.py`.
- **Business Rules:** Sequential `FallbackChain` (`gemini-flash-lite` -> `heuristic`). Tracks `provider`, `model`, `tokens_in`, `tokens_out`, `used_fallback`.
- **Known Limitations:**
  - OpenAI `gpt-4o-mini` adapter specified in BRD / `.env.example` / `AI-EXTRACTION-LOCKED.md` is not implemented.
  - `google-generativeai` (`0.8.4`) is deprecated and configures `api_key` globally per call (`gemini_flash_lite.py:35`).
  - Template `primaryModel` and `fallbackModelsJson` are ignored by `build_chain()`.

---

## 6. B2B Templates / Schemas Module
- **Business Purpose:** Allow B2B organizations to define, edit, seed, and publish immutable extraction schemas.
- **Screens & Components:** `TemplatesPanel` (`templates-panel.tsx`).
- **API Endpoints:** `GET|POST /api/templates`, `GET|PATCH|DELETE /api/templates/[id]`, `POST /api/templates/[id]/publish`, `GET|POST /api/v1/templates`.
- **Database Tables:** `Template`.
- **Business Rules:** `seed=1` provisions `Invoice (GST)` and `KYC ID` published templates with starter regex rules (`templates.ts:16-86`). Published templates reject `PATCH` with `409 TEMPLATE_LOCKED`. Publishing requires `>= 1` field.
- **Known Limitations:** No v2 clone/branch workflow once published; no UI editor for `instructions`, `extraction_rules`, or `primary_model`/`fallback_models`; no sample upload test endpoint (`/v1/templates/{id}/test` missing); `POST /api/v1/extractions` allows unpublished draft templates.

---

## 7. Public API, Webhooks & Usage Ledger Module (B2B v1)
- **Business Purpose:** Programmatic integration surface with API key auth, rate limiting, async/sync extractions, webhook delivery, and template-level metering.
- **Screens & Components:** `SettingsPanel` (`settings-panel.tsx`), `docs/API.md`.
- **API Endpoints:** `/api/v1/api-keys*`, `/api/v1/extractions*`, `/api/v1/templates`, `/api/v1/webhooks*`, `/api/v1/usage`.
- **Backend Modules:** `api-auth.ts`, `api-keys.ts`, `jobs-public.ts`, `rate-limit.ts`, `webhooks.ts`, `usage.ts`.
- **Known Limitations:**
  - Rate limiter (`rate-limit.ts`) is an unbounded in-memory `Map` (memory leak + ineffective in multi-instance/serverless).
  - Webhooks run synchronously inside `/api/internal/job-events` with 1 attempt (no 3-retry queue) and zero SSRF IP validation.
  - `GET /api/v1/webhooks` & `DELETE /api/v1/webhooks/[id]` omit scope checks; `/api/v1/templates/{id}/*` missing.

---

## 8. Quotas, Billing & Cost Ledger Module
- **Business Purpose:** Enforce guest/free/paid quotas, sell Razorpay INR page packs, decrement remaining pages, and estimate per-job INR COGS.
- **Backend & APIs:** `plans.ts`, `quota.ts`, `billing.ts`, `/api/billing/{plans,status,checkout,confirm,razorpay/webhook}`.
- **Database Tables:** `Plan`, `PlanLimit`, `Subscription`, `UsageLedger`, `User`.
- **Known Limitations:**
  - Critical: `/api/billing/razorpay/webhook` accepts unsigned payloads if `RAZORPAY_WEBHOOK_SECRET` is unset.
  - `PlanLimit.maxPagesPerJob` and `maxFileBytes` are never enforced (`storage.ts` hardcodes 10MB).
  - Failed jobs still decrement `freeJobsUsed` and `pagesRemainingMonth`.
  - Non-atomic `consumePages`, redundant `ensurePlansSeeded()` DB calls per request, and old subscription pages orphaned when purchasing a new pack.

---

## 9. Operations, Security & Golden-Metrics Module
- **Business Purpose:** Background stuck-job cleanup, retention purging, upload magic-byte verification, audit logging, and offline benchmark verification.
- **Files:** `ops.ts`, `file-sniff.ts`, `/api/internal/ops`, `scripts/ops_cron.sh`, `scripts/golden_metrics.py`.
- **Known Limitations:**
  - `GET /api/internal/ops?secret=` leaks internal secret in query strings.
  - `AuditLog` is only written on `signup`, `api_key.created`, `job.stuck_swept`, and `job.retention_purged` (missing template edits/deletes, key revocation, webhook CRUD, checkout, failed logins), and has no UI viewer.
  - Golden-set script uses synthetic `.txt` fixtures with inline rules rather than testing the actual `pipeline.py` PDF/OCR path or line-item tables.
