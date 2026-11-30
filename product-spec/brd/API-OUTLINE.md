# API Outline (v1)

Base URL (later): `https://api.nunexa.in/v1` (or chosen domain)  
Local: `http://localhost:3000/api/v1`  
Auth (B2B): `Authorization: Bearer <api_key>`  
Auth (B2C UI): session cookie (same backend job APIs under `/api/...` internal)

---

## Extractions

### `POST /v1/extractions`
Multipart form:
- `file` (required)
- `template_id` (required for B2B; optional B2C internal)
- `mode` = `full_text` | `selected_fields`
- `selected_fields` = JSON array string (optional if confirm step used)
- `multi_invoice` = `auto` | `on` | `off` (optional later)
- `webhook_url` override (optional; else org webhooks)

Response **202**:
```json
{
  "job_id": "clx...",
  "status": "queued",
  "status_url": "/v1/extractions/clx...",
  "classification": null
}
```

Optional header: `Prefer: wait=15` — block up to 15s; return 200 if done else 202.

### `GET /v1/extractions/{id}`
```json
{
  "id": "clx...",
  "status": "completed",
  "stage": "done",
  "classification": { },
  "detected_fields": [ { "name": "invoice_number", "sample": "INV-01", "confidence": 0.94 } ],
  "data": { "invoice_number": "INV-01" },
  "confidence": { "invoice_number": 0.94 },
  "validation": { "ok": true, "issues": [] },
  "model_used": "gemini-2.5-flash-lite",
  "used_fallback": false,
  "billable_pages": 2
}
```

### `POST /v1/extractions/{id}/confirm-fields`
B2C step-2 (also usable from UI proxy):
```json
{
  "selected_fields": ["invoice_number", "total"],
  "custom_fields": ["purchase_order_no"]
}
```
→ continues Stage 3; returns 202 or 200.

### `GET /v1/extractions/{id}/export?format=json|csv|xlsx|docx`
Download file. Org-scoped.

---

## Templates

| Method | Path | Notes |
|---|---|---|
| GET | `/v1/templates` | List org templates |
| POST | `/v1/templates` | Create draft (fields JSON) |
| GET | `/v1/templates/{id}` | Detail |
| PATCH | `/v1/templates/{id}` | Edit draft |
| POST | `/v1/templates/{id}/publish` | Freeze version |
| POST | `/v1/templates/{id}/test` | Run sample file |

---

## Keys, webhooks, usage

| Method | Path |
|---|---|
| POST | `/v1/api-keys` |
| GET | `/v1/api-keys` |
| DELETE | `/v1/api-keys/{id}` |
| GET/POST | `/v1/webhooks` |
| DELETE | `/v1/webhooks/{id}` |
| GET | `/v1/usage?group_by=template&from=&to=` |

---

## Webhook event

`POST` to customer URL:

Headers:
- `X-Signature: sha256=<hmac_hex>`
- `X-Timestamp: <unix>`
- `Content-Type: application/json`

Body:
```json
{
  "event": "extraction.completed",
  "job_id": "clx...",
  "template_id": "tmpl...",
  "organization_id": "org...",
  "classification": { },
  "data": { },
  "confidence": { },
  "warnings": []
}
```

Events: `extraction.completed` | `extraction.failed` | `extraction.review_required`

Verify: HMAC-SHA256 of `timestamp + "." + raw_body` with webhook secret.

---

## Error shape

```json
{
  "error": {
    "code": "QUOTA_EXCEEDED",
    "message": "Free plan allows 7 extractions per account."
  }
}
```

Common codes: `UNAUTHORIZED`, `FORBIDDEN`, `NO_FILE`, `FILE_TOO_LARGE`, `UNSUPPORTED_TYPE`, `PAGE_LIMIT`, `QUOTA_EXCEEDED`, `TEMPLATE_NOT_FOUND`, `JOB_NOT_FOUND`, `VALIDATION_FAILED`, `PROCESSING_FAILED`

---

## Rate limits

Default: 60 req/min per API key identity. Return `429` + `Retry-After`.
