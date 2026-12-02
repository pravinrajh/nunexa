# Code Quality Audit (`audits/code-quality-audit.md`)

> **Scope:** SOLID principles, DRY/duplication, separation of concerns, error handling, typing, naming consistency, dependency hygiene, and static verification across `apps/web` and `apps/worker`.  
> **Confidence:** High — Inspected 100% of application source files.

---

## 1. Static Verification State (`2026-12-02`)

| Check | Result | Notes |
|---|---|---|
| Python AST parse (`apps/worker` & `scripts`) | **PASS** | All Python modules & scripts parse cleanly (`ast.parse`). |
| `scripts/golden_metrics.py` | **PASS** | Header F1 `1.000`, doc-type `1.000` on 3 synthetic text fixtures. |
| `scripts/smoke_p3_rules.py` | **PASS** | Rules engine & fingerprint pass on `sample_gst_invoice.txt`. |
| TypeScript (`tsc --noEmit`) & ESLint (`next lint`) | **UNVERIFIED** | `apps/web/node_modules` not installed in checkout; cannot run locally without `npm install`. |

---

## 2. Structural & Code Quality Findings

### A. Code Duplication (DRY Violations)
1. **Export Route Duplication (`HIGH`):** `apps/web/src/app/api/jobs/[id]/export/route.ts:1-79` and `apps/web/src/app/api/v1/extractions/[id]/export/route.ts:1-76` duplicate 90% identical XLSX workbook building, HTML `.doc` assembly, `escapeHtml`, and header logic instead of sharing a helper in `apps/web/src/backend/export.ts`.
2. **Confirm-Fields Duplication (`MEDIUM`):** `apps/web/src/app/api/jobs/[id]/confirm/route.ts:49-98` and `apps/web/src/app/api/v1/extractions/[id]/confirm-fields/route.ts:29-67` duplicate field-merging against `Template.fieldsJson` and worker notification logic.
3. **Static Brand Site Duplication (`MEDIUM`):** `site/index.html` + `site/styles.css` manually duplicate design tokens, copy, and tool cards from `apps/web/src/app/page.tsx` and `extract-panel.tsx`.

### B. Separation of Concerns & Monolithic Components
1. **`ExtractPanel` (`apps/web/src/frontend/extract-panel.tsx`, 627 lines):** Mixes studio upload dropzone, tool selector, library view, polling hook, field checklist form, confidence badges, quota display, and document shelf inside a single file. Should be decomposed into `UploadDropzone`, `JobWorkSheet`, `DocumentShelf`, and a `useJobPolling` hook.
2. **`SettingsPanel` (`apps/web/src/frontend/settings-panel.tsx`, 400 lines):** Combines Razorpay script loading + checkout state, API key CRUD, webhook CRUD, usage viewer, and API docs snippet in one component.
3. **`apps/worker/app/pipeline.py`:** Mixes file storage path resolution (`upload_root`, `resolve_file`), classification heuristics, PDF parsing, OCR execution, and billing page calculation (`1.5×` multiplier) in one module.

### C. Type Safety, Error Handling & Silent Failures
1. **Silent Exception Swallowing (`HIGH`):**
   - `fetch('${workerUrl}/jobs/${job.id}/process').catch(() => {})` (`jobs/route.ts:121`, `confirm/route.ts:98`, `v1/extractions/route.ts:105`, `confirm-fields/route.ts:67`) silently discards worker connectivity errors without logging.
   - `billing/razorpay/webhook/route.ts:31-33`: `catch { /* order may already be active */ }` hides genuine DB or unexpected errors.
   - `webhooks.ts:76-78`: `catch { code = 0 }` discards network/DNS/TLS failure diagnostics instead of logging or persisting error reason.
2. **Unsafe JSON Parsing Without Runtime Schemas:** Backend and worker call `JSON.parse()` / `json.loads()` across `fieldsJson`, `selectedFieldsJson`, `extractionRulesJson`, and `classificationJson` without `zod` or Pydantic model validation. Notice `jobs/[id]/confirm/route.ts:49` and `v1/extractions/[id]/confirm-fields/route.ts:29` call `JSON.parse(job.detectedFieldsJson)` unguarded by `try/catch`!
3. **`any` & Type Escape Hatches:** `settings-panel.tsx:186` uses `// eslint-disable-next-line @typescript-eslint/no-explicit-any` (`(window as any).Razorpay`) and `usage` is typed `unknown` (`line 30`).
4. **React Key Anti-Pattern (`templates-panel.tsx:290`):** `key={`${f.name}-${idx}`}` causes input unmount/remount and focus loss on every character edited in `f.name`.

### D. Naming & API Inconsistency
1. **Mixed Case Contracts:** `GET /api/jobs` returns Prisma camelCase (`fileName`, `pageCount`, `createdAt`), while `GET /api/jobs/[id]` and `/api/v1/extractions/*` return snake_case (`file_name`, `page_count`, `created_at`).
2. **Outdated Hardcoded Phase Strings:** `/api/health` (`health/route.ts:10`) and worker `/health` (`main.py:295`) hardcode `phase: "P6"` rather than reading package version / git SHA.
3. **Module Import Side-Effect Fragility:** `gemini_flash_lite.py:15` evaluates `PRIMARY_MODEL = os.environ.get(...)` at import time before callers might invoke `load_dotenv()`.
4. **Type Compatibility Trap (`apps/worker`):** Worker code requires Python ≥3.10 due to PEP 604 `X | Y` type unions in runtime contexts (e.g., `dict[str, Any] | None`), while system default Python on host was `3.9.6` (`.python-version` specifies `3.12`).

### E. Dependency Hygiene
- Root `package.json` (`prisma: ^6.11.1`, `@neon/env` unused, `neon.ts` unused) vs `apps/web/package.json` (`prisma: ^6.19.3`).
- `apps/worker/requirements.txt` contains unused `httpx` and `python-multipart`.
- `apps/web/public/*.svg` contains 5 unused Next.js template SVGs.
