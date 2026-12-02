# 16 — Testing & Code Quality Overview

> **Confidence:** High — Verified from `apps/web/tests/*.test.ts`, `apps/worker/tests/*.py`, `scripts/*.py`, and direct execution (`2026-12-02`, post-Phase 4).

---

## 1. Current Testing Inventory (Post-Phase 4)

| Suite / Script | Scope | Dependencies Required | Destructive / DB Side Effects? | Observed Execution Result (`2026-12-02`) |
|---|---|---|---|---|
| `apps/web/npm test` | **72** TypeScript tests (Phase A–5; +6 Phase 5 UX source contracts) | Node `node --test` + `tsc -p tsconfig.test.json` | No | **PASS (`72/72`, `exit=0`)** |
| `python3 -m unittest discover -s apps/worker/tests -v` | **37** Python tests: security, storage, logging, guest, billing lifecycle + Phase 4 (`test_phase4_classify`, `test_phase4_extract`, `test_phase4_validation_memory`) | Python stdlib `unittest` | No | **PASS (`37/37`, `exit=0`)** |
| `apps/web/npm run test:pg` | Live Postgres concurrency | `TEST_DATABASE_URL` | Yes | **NOT EXECUTED** (`POSTGRES_UNAVAILABLE`, exit 2) |
| `scripts/golden_metrics.py` | Rules + production `guess_doc_family` + line-item F1 on 3 synthetic fixtures | Python + worker app | No | **PASS**: GST header F1 `1.000`, doc-type `1.000`, line-item F1 `1.000` (**small fixture set — not population accuracy**) |
| `scripts/smoke_p3_rules.py` | Fingerprint + rules learn path | Python + worker | No | **PASS (`exit=0`)** |
| Live smoke / E2E / R2 / Redis / Razorpay | Integration | Live services | Yes | **Not executed** on this host |

---

## 2. Static & Build Checks Observed (`2026-12-02`, Phase 4)

- **TypeScript (`tsc --noEmit`):** PASS
- **ESLint (`npm run lint`):** PASS (`0` errors/warnings)
- **Python compileall:** PASS
- **Next.js production build:** Not re-run in Phase 4 session (Phase 2/3 previously PASS on `15.5.29`)

---

## 3. Phase 4 Extraction Test Coverage

| Area | Covered |
|---|---|
| Classification | GST/PO/KYC fixtures, weak keyword, empty → unknown |
| Memory merge | Partial update preserves rules; invalid regex rejected; template wins |
| Validation | GSTIN/PAN format; tax mismatch preserves values |
| Confidence | LLM self-score capped; not calibrated |
| Extract | Hallucinated keys dropped; memory failCount on miss |
| Line items | Invoice row heuristic |
| Gemini JSON | Malformed rejected; fenced JSON parsed |

---

## 4. Remaining Untested Workflows

1. Live PostgreSQL financial concurrency (`npm run test:pg`).
2. Live Gemini / OCR with real scanned PDFs (no API key / tesseract system package assumed in unit tests).
3. PaddleOCR accuracy/speed/memory benchmark vs Tesseract on labelled scans.
4. Playwright E2E Studio + B2B API flows.
5. Expanded golden set (rotated/low-quality/multi-page) — current set is **3 text fixtures**.
