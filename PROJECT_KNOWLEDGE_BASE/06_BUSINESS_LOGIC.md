# 06 — Business Logic & Workflows

> **Confidence:** High — All workflows traced line-by-line across UI, API routes, backend services, and Python worker.

---

## 1. Document Extraction State Machine

```
                      POST /api/jobs (B2C)
                      POST /api/v1/extractions (B2B)
                                 │
                                 ▼
                           [ queued ]
                                 │ (worker claim_next_queued / POST /process)
                                 ▼
                  [ processing / stage: classifying → parsing ]
                         │                   │
       parse error       │                   │ parse OK
         ▼               │                   ├───────────────────────────────┐
    [ failed ] ◄─────────┘                   │ selectedFieldsJson == []      │ selectedFieldsJson != []
   (notify: failed)                          ▼                               ▼
                                  [ awaiting_selection ]             [ queued_extract ]
                                 (notify: review_required)                   │
                                             │                               │
                 POST /jobs/[id]/confirm     │                               │
                 POST /v1/.../confirm-fields ┘                               │
                                             └──────────────┬────────────────┘
                                                            ▼
                                                      [ extracting ]
                                                       │          │
                                    extract error      │          │ extract OK (T3 or Chain)
                                         ▼             │          ▼
                                    [ failed ] ◄───────┘    [ completed / stage: done ]
                                  (notify: failed)         (delete original, notify: completed)

    Sweeper (ops.ts): Any non-terminal active job older than STUCK_JOB_MINUTES (30m) → [ failed ] (STUCK_JOB)
```

---

## 2. End-to-End Business Workflows

### Workflow A: B2C Interactive Extraction (Guest or Authenticated User)
1. **Pre-check & Upload (`POST /api/jobs`, `apps/web/src/app/api/jobs/route.ts`):**
   - If authenticated: `assertAuthQuota(userId, organizationId)` (`quota.ts:60-83`) checks if active subscription has `pagesRemainingMonth > 0`; otherwise requires `user.freeJobsUsed < 7` (from `PlanLimit` for `"free"`).
   - If guest: `assertGuestQuota()` (`quota.ts:119-142`) reads/creates `nunexa_guest` cookie, hashes it to `deviceFingerprint`, creates/fetches `GuestSession`, requires `usedJobs < 1`, and assigns the job to `"Guest Pool"` org (`jobs/route.ts:62-66`).
   - Validates size `<= 10 MB` (`storage.ts:5` — *ignores `PlanLimit.maxFileBytes`!*) and runs magic-byte sniffing (`file-sniff.ts`).
   - Creates `Job` (`channel: templateId ? 'b2b' : 'b2c'`, `status: 'queued'`), saves upload to `./.tmp/uploads/{jobId}/{safeName}`, increments `freeJobsUsed` or `GuestSession.usedJobs` immediately (*even before parse succeeds!*), and triggers worker.
2. **Parse & Detect (`apps/worker/app/main.py:94-140`):**
   - Worker classifies & parses (`pipeline.py`), detects candidate fields (`detect_fields.py`), merges any attached template fields (`_merge_template_fields`), and sets `status='awaiting_selection'`.
3. **Field Selection (`POST /api/jobs/[id]/confirm`):**
   - UI (`extract-panel.tsx`) displays `preview_markdown` and checked checkboxes for all detected fields, plus custom field text additions.
   - Confirm API merges selected names with `detectedFieldsJson` or `Template.fieldsJson`, saves `selectedFieldsJson` and `customFieldAttemptsJson`, sets `status='queued_extract'`, and notifies worker.
4. **Extract, Delete Original & Export:**
   - Worker runs `run_extraction` (`extract.py`), stores `extractedJson`, `confidenceJson`, `customFieldAttemptsJson`, `llmModelUsed`, deletes local original file (`originalDeletedAt = now`), and calls `notify_job_event(job_id, "extraction.completed")`.
   - User downloads `xlsx`, `csv`, `doc` (HTML Word package), or `json` via `GET /api/jobs/[id]/export?format=...`.

### Workflow B: B2B Template-Based API Extraction
1. Admin creates draft `Template` (`POST /api/templates` or `/api/v1/templates`), edits fields, and calls `POST /api/templates/[id]/publish` (`isPublished=true`). *(Note: `GET /api/templates?seed=1` seeds starter `"Invoice (GST)"` and `"KYC ID"` templates with regex rules).*
2. Integrator creates API key (`POST /api/v1/api-keys`) and optionally registers webhook (`POST /api/v1/webhooks`).
3. Integrator calls `POST /api/v1/extractions` (`multipart/form-data`: `file`, required `template_id`, optional `selected_fields`, `webhook_url`, header `Prefer: wait=N` up to 30s).
   - **Quota rule (`assertApiQuota`, `quota.ts:99-117`):** Uses active paid `Subscription` if `pagesRemainingMonth > 0`; otherwise checks `UsageLedger.count({ where: { organizationId } }) < 7`! *(Note: does NOT verify `Template.isPublished === true`!)*
   - Pre-populates `selectedFieldsJson` from `selected_fields` or `Template.fieldsJson`.
4. Worker parses, sees `_has_selected_fields == True`, immediately advances `queued_extract` → `extracting` → `completed`.
5. `notify.py` posts to `/api/internal/job-events`:
   - Writes `UsageLedger` (if no row for `jobId` yet) with `costInrEstimate`.
   - Calls `consumePages(organizationId, billablePages)`.
   - Sets `Job.retentionUntil = now + Organization.retentionDays`.
   - Delivers HMAC-SHA256 signed JSON webhook payloads to matching active org `Webhook` rows and `job.webhookOverrideUrl`.

### Workflow C: T3 Rules & Document Memory Learning Loop
- **Fingerprint (`fingerprint.py`):** Extracts up to 24 unique lowercase label prefixes (left side of `:` or short title lines) and hashes via SHA-256 (32 hex chars).
- **Rules Resolution (`extract.py:51-96`):**
  1. Loads `Template.extractionRulesJson` if a template is attached.
  2. Checks `DocumentMemory` by `(organizationId, fingerprint, templateId)` (`memory.py:11-39`). If found, **replaces** template rules with `mem["rulesJson"]`.
  3. `apply_rules` executes each regex (`re.I | re.M`), applies transforms (`remove_commas`, `trim`), sets confidence `0.92`, and checks that all `required_fields` (or all rule fields if none required) are non-empty.
  4. On full hit: increments `DocumentMemory.successCount`, skips LLM (`llmModelUsed="rules:regex-v1"`, cost `₹0`).
- **Rule Learning (`rules_engine.py:51-91`, `extract.py:120-133`):**
  - After LLM or heuristic extraction succeeds, locates each extracted value in `text`, grabs up to 40 chars preceding it matching label characters, constructs `re.escape(label) + r"\s*[:\-]?\s*(.+?)(?:\s*$|\n)"`, and calls `upsert_memory(..., success=True)`.

### Workflow D: Billing, Plans & Cost Estimation
| Plan Code | Max Pages/Job (`PlanLimit`) | Max File (`PlanLimit`) | Quota (`PlanLimit`) | Camera Multiplier | Price (INR) | Pages Granted |
|---|---|---|---|---|---|---|
| `guest` | 5 *(unenforced)* | 10 MB | 1 lifetime job | `1.5×` | ₹0 | 0 |
| `free` | 10 *(unenforced)* | 10 MB | 7 lifetime jobs | `1.5×` | ₹0 | 0 |
| `starter` | 50 *(unenforced)* | 20 MB *(capped at 10MB in `storage.ts`!)* | 100 pages/mo | `1.5×` | ₹499 | 100 |
| `pro` | 100 *(unenforced)* | 50 MB *(capped at 10MB in `storage.ts`!)* | 1000 pages/mo | `1.5×` | ₹1,999 | 1000 |
| `b2b` | 200 *(unenforced)* | 50 MB *(capped at 10MB in `storage.ts`!)* | 5000 pages/mo | `1.5×` | ₹9,999 | 5000 |

*(Note: `plans.ts` prices ₹499/₹1,999/₹9,999 differ from `product-spec/brd/BRD.md:230-232` initial suggestion ₹199/₹699.)*

**COGS Estimation (`billing.ts:9-17`):**
- `rules:*` -> `₹0`
- `*heuristic*` -> `₹0.01 * billablePages`
- `*gemini*` -> `₹0.08 * billablePages`
- `*gpt*` / `*openai*` -> `₹0.20 * billablePages`
- Other -> `₹0.05 * billablePages`

---

## 3. Edge Cases & Failure Modes Observed

1. **Failed extractions bill the user (`internal/job-events/route.ts:36` & `jobs/route.ts:117`):** Quota increments on upload and `UsageLedger`/`consumePages` run on `extraction.failed` as well as `extraction.completed`.
2. **Camera detection relies on filename (`pipeline.py:67`):** `source_type = "camera_capture" if "camera" in path.name.lower() else "image_upload"`. Mobile `<input capture="environment">` files are often named `image.jpg` or `IMG_1234.jpg`, silently bypassing the `1.5×` camera multiplier!
3. **Memory Overwrite Trap (`extract.py:53-58` + `memory.py:66-76`):** If a single non-matching document falls through to AI and learns 2 partial rules, `upsert_memory` overwrites prior fuller rules in `DocumentMemory`, and next run overrides `Template.extractionRulesJson`!
4. **No validation against `Template.primaryModel` / `fallbackModelsJson`:** Columns exist in DB and serializer, ignored by worker.
5. **`ValidationJson` Never Populated:** `Job.validationJson` exists in Prisma (`schema.prisma:112`) and `jobs-public.ts:24`, **but no worker code ever writes to `validationJson`**! `jobs-public.ts:42` synthesizes `{ ok: job.status === 'completed', issues: [] }` when null.
