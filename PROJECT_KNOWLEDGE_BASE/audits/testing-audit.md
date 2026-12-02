# Testing Audit (`audits/testing-audit.md`)

> **Scope:** Evaluation of test infrastructure, script reliability, workflow coverage, edge-case blind spots, and CI readiness.  
> **Confidence:** High — Executed non-destructive scripts and inspected all test/script files.

---

## 1. Test Coverage Matrix by Layer

| Layer / Workflow | Unit Tests | Integration / API Tests | E2E / UI Tests | Current Verification Mechanism |
|---|---|---|---|---|
| **Auth & Org Signup** | None | None | None | Indirectly hit by `smoke_p4_api.py`, `smoke_p5_billing.py`, `smoke_p6_ops.py` |
| **Tenant Isolation / RBAC / IDOR** | **27 TS tests** (`step1`, `step5`) | Route handlers w/ `FakeDb` | None | Verified via `npm test` (`apps/web/tests/step1-idor.test.ts`, `step5-rbac-scopes.test.ts`) |
| **Quota & Billing (Razorpay + Packs)** | **6 TS tests** (`step2`) | Route handlers + `smoke_p5_billing.py` | None | Verified fail-closed prod, HMAC, replay/amount checks via `step2-razorpay.test.ts`; live `consumePages` concurrency unverified |
| **Public API (`/v1/*`) & Webhooks / SSRF** | **12 TS tests** (`step4`, `step5`) | Real HTTP SSRF + `smoke_p4_api.py` | None | Verified scopes, RBAC, draft blocking, DNS rebinding & redirect SSRF (`step4-ssrf.test.ts`, `step5-rbac-scopes.test.ts`) |
| **Internal & Worker Auth** | **5 TS + 5 Python tests** | Route + `main.py` handler tests | None | Verified via `step3-internal-auth.test.ts` and `apps/worker/tests/test_security.py` |
| **Worker Classify & OCR (`pipeline.py`)** | **Phase 4 classify + billing lifecycle OCR stubs** | Golden + smoke | None | `test_phase4_classify.py`; production classifier in `golden_metrics.py`; scanned PDF E2E still open |
| **Image Preprocessing (`image_preprocess.py`)** | **None** | **None** | **None** | Deskew/contrast still lightly covered via billing stubs only |
| **T3 Rules & Document Memory** | **Phase 4 merge/failCount/template priority** | `smoke_p3_rules.py` | None | `test_phase4_validation_memory.py` + `test_phase4_extract.py`; live Postgres memory SQL still open |
| **Stage 3 AI (`gemini_flash_lite.py` & `FallbackChain`)** | **JSON parse + hallucination drop + memory miss** | **None** (no live Gemini) | None | `test_phase4_extract.py`; live provider calls not executed |
| **Exports (CSV / XLSX / DOCX / JSON)** | **5 TS tests** (`phase2-exports`) | Route download headers + archives | None | Verified via `npm test` (`ExcelJS` workbooks, OpenXML `.docx` ZIP parsing, CSV formula escaping, filename sanitization) |
| **Cloud Storage & Migration** | **6 TS + 2 Python tests** (`phase2-storage`, `test_storage.py`) | Local + in-process HTTP S3 mock | None | Verified upload/stream/signed URLs/delete/ownership/`410`/legacy fallback/idempotent migration (`npm test` & `unittest`); live R2/S3 creds required in prod |
| **Distributed Rate Limiting** | **4 TS tests** (`phase2-ratelimit`) | Upstash HTTP mock + mocked `ioredis` Lua | None | Verified proxy IP trust, XFF spoofing protection, multi-instance state, fail-closed prod & endpoint throttling (`npm test`); live Redis absent locally |
| **DB Migrations & Duplicate Audit** | **2 TS tests** (`phase2-db-migrations`) | Schema + SQL DDL + mock audit | None | Verified baseline & index SQL + duplicate detection (`npm test`); live Postgres `migrate deploy` blocked by absent local DB |
| **Logging, Errors & Guest Isolation** | **7 TS + 4 Python tests** (`phase2-errors-logging`, `phase2-guest-isolation`, `test_logging_health.py`, `test_guest_isolation.py`) | Route error handlers + worker stubs | None | Verified secret/KYC scrubbing, `X-Request-Id`, safe `5xx`, minimal `/health`, `"Guest Pool"` removal & `DocumentMemory` skip |
| **Frontend React Components** | **None** | **None** | **None** | Zero Vitest/RTL or Playwright tests (which hid `TemplatesPanel` input focus bug and dead Studio tool cards) |

---

## 2. Structural Flaws in Existing Verification Scripts

1. **Golden metrics still fixture-limited (Phase 4 improved classifier coupling):**
   - Now uses production `guess_doc_family` + `extract_line_items`; still uses script-local rule profiles (acceptable for BRD §12 gate).
   - Still only **3 synthetic `.txt` cases** — line-item F1 measured for GST fixture only; rotated/scan PDFs not in the automated gate.
2. **Brittle Environment Assumptions in `smoke_p5_billing.py` & `smoke_p6_ops.py`:**
   - Directly shell out to `psql` CLI (`subprocess.check_call(["psql", ...])`) and parse `.env` manually instead of using `psycopg` or clean API test fixtures, AND mutate the configured dev database without isolated transaction rollbacks or cleanup.
   - `smoke_p5_billing.py:89` and `smoke_p6_ops.py:121,141` interpolate variables into SQL strings.
3. **Zero CI Enforcement:** `.github/workflows/` has only `pages.yml`. Pull requests and pushes to `main` never run `tsc`, `eslint`, `next build`, unit tests, or Python checks.

---

## 3. Security Test Setup & Remaining Test Pyramid Gaps

- **Established in Phase A + Phase 2 (51 TS + 11 Python Automated Tests):**
  - `apps/web/npm test` (`tsc -p tsconfig.test.json` + Node `node --test` against real Next.js route handlers & backend modules with `FakeDb` and in-process HTTP mocks): **51 tests across 11 suites** (`step1-idor`, `step2-razorpay`, `step3-internal-auth`, `step4-ssrf`, `step5-rbac-scopes`, `phase2-storage`, `phase2-ratelimit`, `phase2-exports`, `phase2-db-migrations`, `phase2-errors-logging`, `phase2-guest-isolation`).
  - `python3 -m unittest discover -s apps/worker/tests -v`: **11 tests across 4 files** (`test_security.py`, `test_storage.py`, `test_logging_health.py`, `test_guest_isolation.py`).
- **Remaining Recommendations for Phase 3:**
  1. **Live External Integration & Python Worker Pipeline Suite (`pytest` in `apps/worker`):** Test against real PostgreSQL (`prisma migrate deploy` + `FOR UPDATE SKIP LOCKED` + `$transaction`), real Redis/R2, `classify_and_parse` on `p1-digital.pdf`/`p1-scan.png`, and mocked `GeminiFlashLiteExtractor` fallback chain tests.
  2. **CI Workflow & E2E (`Playwright`):** Add GitHub Actions running `tsc`, `eslint`, `npm test`, `unittest`, `next build`, and browser E2E.
