# Application Execution Flow Diagrams

> **Confidence:** High — Traced directly through `jobs/route.ts`, `v1/extractions/route.ts`, `main.py`, `pipeline.py`, `extract.py`, `notify.py`, and `internal/job-events/route.ts`.

---

## 1. End-to-End B2C & B2B Extraction Sequence

```mermaid
sequenceDiagram
    autonumber
    actor User as Client (B2C UI or B2B API)
    participant Web as Next.js API (apps/web)
    participant Disk as ./.tmp/uploads
    participant DB as PostgreSQL
    participant Worker as Python Worker (apps/worker)
    participant AI as Gemini Flash-Lite
    participant Hook as Customer Webhook

    User->>Web: POST /api/jobs or /api/v1/extractions (multipart file)
    Web->>Web: Check quota (assertAuthQuota / assertGuestQuota / assertApiQuota)
    Web->>Web: Magic-byte sniff + size <= 10MB (file-sniff.ts, storage.ts)
    Web->>DB: INSERT Job (status="queued", selectedFieldsJson if B2B)
    Web->>Disk: Write file ({jobId}/{safeName})
    Web->>DB: bumpAuthQuota / bumpGuestQuota (if free/guest)
    Web-->>Worker: POST /jobs/{id}/process (fire-and-forget)
    Web-->>User: 202 Accepted { job_id, status: "queued" }

    Note over Worker,DB: Also polled every 2s via FOR UPDATE SKIP LOCKED
    Worker->>DB: Claim Job → status="processing", stage="classifying"
    Worker->>Disk: Read original file
    Worker->>Worker: Stage 0/1 (PyMuPDF text or Pillow preprocess + Tesseract OCR)
    Worker->>Worker: Stage 2 (detect_fields.py + merge template fields)

    alt selectedFieldsJson is empty (B2C interactive)
        Worker->>DB: UPDATE Job status="awaiting_selection", previewMarkdown, detectedFieldsJson
        Worker->>Web: POST /api/internal/job-events (extraction.review_required)
        User->>Web: GET /api/jobs/{id} (poll every 1.5s) → sees preview + checkboxes
        User->>Web: POST /api/jobs/{id}/confirm { selected_fields, custom_fields }
        Web->>DB: UPDATE Job status="queued_extract", selectedFieldsJson
        Web-->>Worker: POST /jobs/{id}/process
        Worker->>DB: Claim Job → status="extracting"
    else selectedFieldsJson already populated (B2B template)
        Worker->>DB: UPDATE Job status="queued_extract" → claim → "extracting"
    end

    Worker->>Worker: compute_fingerprint() + lookup_memory()
    Worker->>Worker: apply_rules() (T3 regex check)

    alt All required fields matched by T3 rules
        Note over Worker: Skip AI completely (llmModelUsed = "rules:regex-v1")
    else Rules missed or incomplete
        Worker->>AI: FallbackChain: GeminiFlashLiteExtractor.extract()
        alt Gemini succeeds
            AI-->>Worker: JSON data + _confidence + token counts
        else Gemini unavailable or fails
            Worker->>Worker: HeuristicExtractor.extract()
        end
        Worker->>DB: Upsert DocumentMemory with auto-generated regex rules
    end

    Worker->>DB: UPDATE Job status="completed", extractedJson, confidenceJson, originalDeletedAt
    Worker->>Disk: Unlink original file
    Worker->>Web: POST /api/internal/job-events (extraction.completed)
    Web->>DB: INSERT UsageLedger + consumePages() + set retentionUntil
    Web->>Hook: POST signed payload (X-Signature, X-Timestamp)
    User->>Web: GET /api/jobs/{id}/export?format=xlsx|csv|docx|json
```

---

## 2. Stage 3 Extractor & Memory Resolution Flow

```mermaid
flowchart TD
    Start["Stage 3: run_extraction(preview_markdown, fields)"] --> FP["compute_fingerprint(preview_markdown)"]
    FP --> TplRules["Load template_rules (if templateId)"]
    TplRules --> MemLookup["lookup_memory(orgId, fingerprint, templateId)"]
    MemLookup --> MemCheck{"DocumentMemory has rulesJson?"}
    MemCheck -- Yes --> Override["Replace rules with mem_rules\n(Known Bug: overwrites template_rules)"]
    MemCheck -- No --> KeepRules["Keep template_rules"]
    Override --> HasRules{"rules non-empty?"}
    KeepRules --> HasRules

    HasRules -- Yes --> Apply["apply_rules(text, rules, required)"]
    Apply --> AllFound{"All required fields extracted?"}
    AllFound -- Yes --> ReturnT3["Return rules:regex-v1 (0 tokens, ₹0)\nIncrement DocumentMemory.successCount"]
    AllFound -- No --> BuildChain["build_chain(EXTRACTOR_FALLBACK_CHAIN)"]
    HasRules -- No --> BuildChain

    BuildChain --> HasGemini{"GEMINI_API_KEY set?"}
    HasGemini -- Yes --> TryGemini["Call GeminiFlashLiteExtractor"]
    HasGemini -- No --> TryHeuristic["Call HeuristicExtractor"]
    TryGemini -- Success --> LearnRules["generate_rules_from_extraction()"]
    TryGemini -- Fail/Empty --> TryHeuristic
    TryHeuristic -- Success --> LearnRules
    TryHeuristic -- Fail --> FailJob["Raise RuntimeError → status=failed"]

    LearnRules --> UpsertMem["upsert_memory(success=True)"]
    UpsertMem --> CapConf["Cap confidence if handwriting_suspected (<= 0.65)"]
    CapConf --> Done["Persist Job & notify_job_event"]
```
