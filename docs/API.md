# Nunexa Public API (v1)

Base: `http://localhost:3000/api/v1`  
Auth: `Authorization: Bearer nx_live_<prefix>_<secret>`

Create keys in the app **Settings** tab (secret shown once). Rate limit: **60 req/min** per key (`429` + `Retry-After`).

## Extractions

```bash
export NUNEXA_KEY='nx_live_…'
export TEMPLATE_ID='…'

curl -s -X POST http://localhost:3000/api/v1/extractions \
  -H "Authorization: Bearer $NUNEXA_KEY" \
  -F file=@invoice.pdf \
  -F template_id=$TEMPLATE_ID
# → 202 { "job_id", "status_url" }

# Optional: Prefer: wait=15  (block up to 15s)

curl -s http://localhost:3000/api/v1/extractions/$JOB_ID \
  -H "Authorization: Bearer $NUNEXA_KEY"

curl -sL "http://localhost:3000/api/v1/extractions/$JOB_ID/export?format=csv" \
  -H "Authorization: Bearer $NUNEXA_KEY" -o out.csv
```

If the job stops at `awaiting_selection`:

```bash
curl -s -X POST http://localhost:3000/api/v1/extractions/$JOB_ID/confirm-fields \
  -H "Authorization: Bearer $NUNEXA_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"selected_fields":["invoice_number","total_amount"]}'
```

## Templates / keys / webhooks / usage

| Method | Path |
|---|---|
| GET/POST | `/api/v1/templates` |
| GET/POST | `/api/v1/api-keys` (create via session/Settings) |
| DELETE | `/api/v1/api-keys/{id}` |
| GET/POST | `/api/v1/webhooks` |
| DELETE | `/api/v1/webhooks/{id}` |
| GET | `/api/v1/usage?group_by=template` |

## Webhook verification

Headers: `X-Timestamp`, `X-Signature: sha256=<hex>`  
Payload MAC: `HMAC-SHA256(secret, "{timestamp}.{raw_body}")`.

Events: `extraction.completed`, `extraction.failed`, `extraction.review_required`.

Point a webhook at [webhook.site](https://webhook.site), run an extract, confirm the signed POST arrives.
