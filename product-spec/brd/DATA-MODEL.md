# Data Model

Logical entities for PostgreSQL. Map to Prisma (or SQLAlchemy) during P0/P1.

---

## Tenant & auth

### Organization
- id, name, status, retention_days (default 90), created_at, updated_at

### User
- id, email unique, name, password_hash, status, created_at

### OrganizationMember
- id, organization_id, user_id, role (`admin`|`member`|`api`)
- unique(organization_id, user_id)

### GuestSession
- id, device_fingerprint, used_jobs (int), created_at, last_seen_at

---

## Plans & usage

### Plan
- id, code (`guest`|`free`|`starter`|`pro`|`b2b`), name

### PlanLimit
- plan_id, max_pages_per_job, max_file_bytes, max_jobs_lifetime nullable, max_pages_month nullable, camera_page_multiplier (default 1.5)

### Subscription
- id, organization_id, plan_id, razorpay_ids, status, current_period_end, pages_remaining_month

### UsageLedger
- id, organization_id, user_id nullable, template_id nullable, job_id
- billable_pages, tier_mix_json, model_used, cost_inr_estimate, created_at
- indexes: (organization_id, created_at), (template_id, created_at)

---

## Templates & memory

### Template
- id, organization_id, name, document_type
- fields_json, instructions, version, is_published
- extraction_rules_json, fingerprint_hints_json
- primary_model, fallback_models_json
- created_at, updated_at

### DocumentMemory
- id, organization_id nullable (null = global heuristics), template_id nullable
- fingerprint, doc_type, label_map_json, rules_json
- success_count, fail_count, last_seen_at

---

## Jobs & classification

### Job
- id, organization_id nullable, user_id nullable, guest_session_id nullable
- channel (`b2c`|`b2b`), template_id nullable
- mode (`full_text`|`selected_fields`)
- selected_fields_json, custom_field_requests_json
- file_name, file_size, mime_type, storage_key
- status, stage
- page_count, billable_pages
- classification_json          -- DocumentProfile snapshot
- preview_text / preview_markdown
- detected_fields_json
- extracted_json, validation_json, confidence_json
- ocr_engine, llm_model_used, used_fallback
- error_code, error_message
- original_deleted_at, retention_until
- webhook_id nullable, webhook_sent, webhook_sent_at, webhook_response
- total_processing_ms, created_at, completed_at

### PageProfile (normalized; or embed in classification_json for v1)
- id, job_id, page_number
- needs_ocr, reasons_json, layout_json
- pipeline_tier, parse_engine, ocr_confidence
- has_table, has_handwriting

### DetectedField (optional normalized)
- id, job_id, name, sample_value, bbox_json, confidence, selected

### CustomFieldAttempt
- id, job_id, query, found, value, confidence, model, created_at

---

## API & webhooks

### ApiKey
- id, organization_id, key_prefix, secret_hash, name, scopes, status
- expires_at, last_used_at, created_at

### Webhook
- id, organization_id, url, secret, events_json, status
- template_filter_json nullable
- last_triggered_at, last_response_code

### AuditLog
- id, organization_id, actor_id, actor_type, action
- resource_type, resource_id, request_id, metadata_json, timestamp

---

## Classification JSON shape (stored on Job)

```json
{
  "source_type": "pdf_mixed",
  "doc_type": "gst_invoice",
  "doc_type_confidence": 0.86,
  "page_count": 2,
  "ocr_page_count": 1,
  "fingerprint": "sha256:...",
  "classifier_version": "1.0.0",
  "pages": [
    {
      "page_number": 1,
      "needs_ocr": false,
      "reasons": [],
      "layout": {
        "column_count": 1,
        "is_complex": true,
        "reasons": ["table-likely"],
        "ruled_table_count": 1
      },
      "pipeline_tier": "T0"
    },
    {
      "page_number": 2,
      "needs_ocr": true,
      "reasons": ["scanned"],
      "layout": { "column_count": 1, "is_complex": false, "reasons": [] },
      "pipeline_tier": "T1"
    }
  ]
}
```

---

## v1 simplification

Embed `PageProfile` inside `Job.classification_json` until reporting needs SQL filters on tiers. Promote to table in P6 if needed.
