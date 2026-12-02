# Phase 6 — Developer API guide

Base path: `/api/v1`  
Auth: `Authorization: Bearer nx_live_<prefix>_<secret>` (or signed-in session with role scopes)

## Lifecycle

1. Authenticate with API key  
2. `POST /api/v1/extractions` (multipart `file` + published `template_id`)  
3. Poll `GET /api/v1/extractions/{id}`  
4. Optional `POST /api/v1/extractions/{id}/confirm-fields`  
5. Export `GET /api/v1/extractions/{id}/export?format=json|csv|xlsx|docx`  
6. Receive webhooks (`extraction.completed` / `.failed` / workflow events)

## New / improved endpoints

| Endpoint | Notes |
|---|---|
| `GET /api/v1/extractions?cursor=&limit=&status=` | Cursor pagination |
| `GET /api/v1/templates/{id}` | Org-scoped template fetch |
| `GET /api/v1/workflows` | Built-in + org workflows |
| `POST /api/v1/workflows/runs` | Attach workflow to existing job (`Idempotency-Key`) |
| `GET /api/v1/metrics?days=30` | Estimated AI cost/perf (not invoices) |
| `GET /api/v1/webhooks/deliveries` | Delivery history |
| `POST /api/v1/webhooks/deliveries/{id}/retry` | Manual retry |
| `PATCH /api/v1/webhooks/{id}` | Enable/disable |

## Scopes

`extract:*`, `templates:*`, `webhooks:*`, `usage:read`, `workflows:read|write`, `metrics:read`

## Webhook verification (Node)

```js
const crypto = require('crypto')
function verify(secret, timestamp, rawBody, signatureHeader) {
  const expected = 'sha256=' + crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex')
  const a = Buffer.from(expected)
  const b = Buffer.from(String(signatureHeader || ''))
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}
```

## Python example

```python
import hmac, hashlib, requests

API_KEY = "nx_live_..."
r = requests.post(
    "https://app.example.com/api/v1/extractions",
    headers={"Authorization": f"Bearer {API_KEY}"},
    files={"file": open("invoice.pdf", "rb")},
    data={"template_id": "tmpl_..."},
)
print(r.status_code, r.json())
```

## Idempotency

- Extractions create: existing header support  
- Workflow runs: `Idempotency-Key` / `idempotency_key`  
- Platform events: unique `idempotencyKey`
