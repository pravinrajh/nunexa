# Phase 6 — Integration foundation

## Delivered

- Public REST API (`/api/v1`) with scopes, rate limits, idempotency, cursor pagination
- Webhook outbox with HMAC, retries, delivery history, manual retry
- Structured exports: JSON, CSV, Excel, DOCX (existing Phase 2 exporters)
- Workflow attachment API for automation pipelines

## Explicitly not implemented as full connectors

Google Sheets, Microsoft Graph Excel online, ERP/CRM push adapters were evaluated and **deferred**. Reasons:

- OAuth app registration + token refresh complexity
- Customer-specific field mapping
- Duplicate prevention semantics vary by system
- Operational support burden without clear demand signal

Recommended path: use webhooks + `/export` into customer-owned middleware, or add a connector only when a concrete customer contract exists.
