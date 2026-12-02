# Phase 6 — AI cost intelligence

## What is measured

On extraction completion (`/api/internal/job-events`), Nunexa stores:

- `Job.estimatedCostPaise`
- `Job.processingMetricsJson` (model, tokens, pages, OCR engine, attempt count, rates)

Estimates use env-tunable rates (paise):

- `AI_COST_INPUT_PAISE_PER_1K` (default 2)
- `AI_COST_OUTPUT_PAISE_PER_1K` (default 8)
- `AI_COST_OCR_PAISE_PER_PAGE` (default 1)
- `AI_COST_RULES_FLAT_PAISE` (default 0)

**These are platform estimates — not provider invoices.**

## Org overview

`GET /api/v1/metrics?days=30` returns averages, failure rate, model distribution, and estimated cost per job/page.

## Caching / reuse principles (implemented constraints)

- Workflow sync reuses completed job extraction output (no duplicate LLM).
- Document Memory (Phase 4) remains org-scoped.
- Cache keys / memory fingerprints must never cross organisations.
