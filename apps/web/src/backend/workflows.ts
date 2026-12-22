import { randomBytes } from 'crypto'
import { db } from '@/backend/db'
import { deliverJobWebhooks } from '@/backend/webhooks'

export type WorkflowStepDef = {
  key: string
  name: string
  type: 'classify' | 'extract' | 'validate' | 'export_ready'
}

export const BUILTIN_WORKFLOWS: Array<{
  code: string
  name: string
  description: string
  documentType: string
  steps: WorkflowStepDef[]
}> = [
  {
    code: 'invoice_standard',
    name: 'Invoice workflow',
    description: 'Classify → extract fields → validate tax/totals → ready to export',
    documentType: 'invoice',
    steps: [
      { key: 'classify', name: 'Identify document', type: 'classify' },
      { key: 'extract', name: 'Extract fields', type: 'extract' },
      { key: 'validate', name: 'Validate GST/totals', type: 'validate' },
      { key: 'export_ready', name: 'Mark export ready', type: 'export_ready' },
    ],
  },
  {
    code: 'po_standard',
    name: 'Purchase order workflow',
    description: 'Classify → extract PO details/line items → validate → export ready',
    documentType: 'po',
    steps: [
      { key: 'classify', name: 'Identify document', type: 'classify' },
      { key: 'extract', name: 'Extract PO fields', type: 'extract' },
      { key: 'validate', name: 'Validate required fields', type: 'validate' },
      { key: 'export_ready', name: 'Mark export ready', type: 'export_ready' },
    ],
  },
  {
    code: 'receipt_standard',
    name: 'Receipt workflow',
    description: 'Classify → extract merchant/date/totals → validate → export ready',
    documentType: 'receipt',
    steps: [
      { key: 'classify', name: 'Identify document', type: 'classify' },
      { key: 'extract', name: 'Extract receipt fields', type: 'extract' },
      { key: 'validate', name: 'Validate amounts', type: 'validate' },
      { key: 'export_ready', name: 'Mark export ready', type: 'export_ready' },
    ],
  },
  {
    code: 'general_extract',
    name: 'General document workflow',
    description: 'Classify → extract selected fields → validate → export ready',
    documentType: 'other',
    steps: [
      { key: 'classify', name: 'Identify document', type: 'classify' },
      { key: 'extract', name: 'Extract fields', type: 'extract' },
      { key: 'validate', name: 'Validate output', type: 'validate' },
      { key: 'export_ready', name: 'Mark export ready', type: 'export_ready' },
    ],
  },
]

/** Ensure built-in workflow definitions exist (org-scoped copies for listing). */
export async function ensureBuiltinWorkflows(organizationId: string) {
  for (const wf of BUILTIN_WORKFLOWS) {
    const existing = await db.workflowDefinition.findFirst({
      where: { organizationId, code: wf.code, version: 1 },
    })
    if (existing) continue
    await db.workflowDefinition.create({
      data: {
        id: `wfdef_${randomBytes(10).toString('hex')}`,
        organizationId,
        code: wf.code,
        name: wf.name,
        description: wf.description,
        documentType: wf.documentType,
        version: 1,
        isBuiltin: true,
        isActive: true,
        stepsJson: JSON.stringify(wf.steps),
      },
    })
  }
}

export function serializeWorkflowDefinition(row: {
  id: string
  code: string
  name: string
  description: string | null
  documentType: string
  version: number
  isBuiltin: boolean
  isActive: boolean
  stepsJson: string
  createdAt: Date
  updatedAt: Date
}) {
  let steps: WorkflowStepDef[] = []
  try {
    steps = JSON.parse(row.stepsJson)
  } catch {
    steps = []
  }
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    description: row.description,
    document_type: row.documentType,
    version: row.version,
    is_builtin: row.isBuiltin,
    is_active: row.isActive,
    steps,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  }
}

/**
 * Start a workflow run attached to an existing job (created through normal quota path).
 * Idempotent on idempotencyKey.
 */
export async function startWorkflowRun(opts: {
  organizationId: string
  workflowDefinitionId: string
  jobId: string
  idempotencyKey?: string | null
  input?: Record<string, unknown>
}) {
  if (opts.idempotencyKey) {
    const existing = await db.workflowRun.findUnique({ where: { idempotencyKey: opts.idempotencyKey } })
    if (existing) return existing
  }

  const def = await db.workflowDefinition.findFirst({
    where: { id: opts.workflowDefinitionId, organizationId: opts.organizationId, isActive: true },
  })
  if (!def) throw Object.assign(new Error('Workflow definition not found'), { code: 'NOT_FOUND', status: 404 })

  const job = await db.job.findFirst({
    where: { id: opts.jobId, organizationId: opts.organizationId },
  })
  if (!job) throw Object.assign(new Error('Job not found for organization'), { code: 'NOT_FOUND', status: 404 })

  let steps: WorkflowStepDef[] = []
  try {
    steps = JSON.parse(def.stepsJson)
  } catch {
    steps = []
  }

  const run = await db.workflowRun.create({
    data: {
      id: `wfrun_${randomBytes(10).toString('hex')}`,
      organizationId: opts.organizationId,
      workflowDefinitionId: def.id,
      jobId: job.id,
      status: 'running',
      currentStep: steps[0]?.key ?? null,
      inputJson: JSON.stringify(opts.input ?? {}),
      idempotencyKey: opts.idempotencyKey || null,
      startedAt: new Date(),
      steps: {
        create: steps.map((s, i) => ({
          id: `wfstep_${randomBytes(8).toString('hex')}`,
          stepKey: s.key,
          stepOrder: i,
          status: i === 0 ? 'running' : 'pending',
          startedAt: i === 0 ? new Date() : null,
        })),
      },
    },
    include: { steps: true },
  })

  await deliverJobWebhooks({
    organizationId: opts.organizationId,
    jobId: job.id,
    event: 'workflow.started',
    templateId: job.templateId,
    workflowRunId: run.id,
    data: { workflow_code: def.code, workflow_run_id: run.id },
  })

  // Advance classify if job already past parse
  await syncWorkflowWithJob(run.id)
  return run
}

/**
 * Map job lifecycle onto workflow steps without re-running extraction.
 */
export async function syncWorkflowWithJob(workflowRunId: string) {
  const run = await db.workflowRun.findUnique({
    where: { id: workflowRunId },
    include: { steps: { orderBy: { stepOrder: 'asc' } }, job: true, workflowDefinition: true },
  })
  if (!run || !run.job) return null
  if (run.status === 'completed' || run.status === 'canceled') return run

  const job = run.job
  const mark = async (key: string, status: 'completed' | 'failed' | 'running' | 'skipped', output?: unknown) => {
    const step = run.steps.find((s) => s.stepKey === key)
    if (!step) return
    if (step.status === 'completed' && status === 'completed') return
    await db.workflowStepRun.update({
      where: { id: step.id },
      data: {
        status,
        attemptCount: { increment: status === 'running' ? 0 : 1 },
        outputJson: output != null ? JSON.stringify(output) : step.outputJson,
        errorMessage: status === 'failed' ? job.errorMessage : null,
        startedAt: step.startedAt ?? new Date(),
        completedAt: status === 'completed' || status === 'failed' || status === 'skipped' ? new Date() : null,
      },
    })
  }

  if (['uploading', 'queued', 'processing', 'classifying', 'parsing'].includes(job.status)) {
    await mark('classify', 'running')
    return run
  }

  if (job.classificationJson || job.status === 'awaiting_selection' || job.status === 'queued_extract' || job.status === 'extracting' || job.status === 'completed') {
    await mark('classify', 'completed', { classification: true })
  }

  if (job.status === 'awaiting_selection') {
    await mark('extract', 'running')
    await db.workflowRun.update({ where: { id: run.id }, data: { currentStep: 'extract' } })
    return run
  }

  if (['queued_extract', 'extracting'].includes(job.status)) {
    await mark('extract', 'running')
    await db.workflowRun.update({ where: { id: run.id }, data: { currentStep: 'extract' } })
    return run
  }

  if (job.status === 'failed' || job.status === 'canceled') {
    await mark('extract', 'failed')
    await db.workflowRun.update({
      where: { id: run.id },
      data: {
        status: 'failed',
        errorCode: job.errorCode,
        errorMessage: job.errorMessage,
        completedAt: new Date(),
        currentStep: 'extract',
      },
    })
    await deliverJobWebhooks({
      organizationId: run.organizationId,
      jobId: job.id,
      event: 'workflow.failed',
      templateId: job.templateId,
      workflowRunId: run.id,
      error: { code: job.errorCode, message: job.errorMessage },
    })
    return run
  }

  if (job.status === 'completed') {
    await mark('extract', 'completed', { extracted: true })
    await mark('validate', 'completed', {
      validation: job.validationJson || (job.confidenceJson ? 'nested_confidence' : null),
    })
    await mark('export_ready', 'completed', { export_formats: ['json', 'csv', 'xlsx', 'docx'] })
    const updated = await db.workflowRun.update({
      where: { id: run.id },
      data: {
        status: 'completed',
        currentStep: 'export_ready',
        outputJson: job.extractedJson,
        completedAt: new Date(),
      },
    })
    await deliverJobWebhooks({
      organizationId: run.organizationId,
      jobId: job.id,
      event: 'workflow.completed',
      templateId: job.templateId,
      workflowRunId: run.id,
      data: { workflow_run_id: run.id },
      confidence: job.confidenceJson ? safeJson(job.confidenceJson) : null,
    })
    return updated
  }

  return run
}

function safeJson(raw: string) {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export function serializeWorkflowRun(row: {
  id: string
  organizationId: string
  workflowDefinitionId: string
  jobId: string | null
  status: string
  currentStep: string | null
  errorCode: string | null
  errorMessage: string | null
  startedAt: Date | null
  completedAt: Date | null
  createdAt: Date
  steps?: Array<{
    stepKey: string
    stepOrder: number
    status: string
    attemptCount: number
    errorMessage: string | null
    startedAt: Date | null
    completedAt: Date | null
  }>
}) {
  return {
    id: row.id,
    organization_id: row.organizationId,
    workflow_definition_id: row.workflowDefinitionId,
    job_id: row.jobId,
    status: row.status,
    current_step: row.currentStep,
    error_code: row.errorCode,
    error_message: row.errorMessage,
    started_at: row.startedAt,
    completed_at: row.completedAt,
    created_at: row.createdAt,
    steps: (row.steps || []).map((s) => ({
      key: s.stepKey,
      order: s.stepOrder,
      status: s.status,
      attempt_count: s.attemptCount,
      error_message: s.errorMessage,
      started_at: s.startedAt,
      completed_at: s.completedAt,
    })),
  }
}
