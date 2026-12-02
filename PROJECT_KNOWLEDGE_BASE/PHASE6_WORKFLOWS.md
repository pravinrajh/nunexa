# Phase 6 — Workflow engine

Configuration-based pipelines (no visual builder).

## Models

- `WorkflowDefinition` — versioned steps JSON, org-scoped builtins
- `WorkflowRun` — execution record + optional `idempotencyKey`
- `WorkflowStepRun` — per-step status/history

## Built-ins

Seeded per org by `ensureBuiltinWorkflows()`:

- `invoice_standard`
- `po_standard`
- `receipt_standard`
- `general_extract`

Steps: classify → extract → validate → export_ready

## Execution model

1. Create a normal extraction job (quota/billing path unchanged).
2. `POST /api/v1/workflows/runs` with `job_id` + `workflow_code` or `workflow_id`.
3. `syncWorkflowWithJob` maps job lifecycle onto steps **without re-running extraction**.
4. Job completion/failure in `/api/internal/job-events` syncs linked runs.

## APIs

- `GET /api/v1/workflows`
- `GET|POST /api/v1/workflows/runs`
- `GET|POST /api/v1/workflows/runs/{id}` (POST refreshes sync)
