import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { requireSession } from '@/backend/session'
import { validateExtraction } from '@/backend/validation'

function parseJson(raw: string | null) {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

async function loadJob(id: string, organizationId?: string) {
  return organizationId
    ? db.job.findFirst({ where: { id, organizationId } })
    : db.job.findFirst({ where: { id } })
}

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const session = await requireSession()
  const { id } = await ctx.params

  const job = await loadJob(id, session?.user?.organizationId)
  if (!job) {
    return NextResponse.json({ error: { code: 'JOB_NOT_FOUND', message: 'Job not found' } }, { status: 404 })
  }

  return NextResponse.json({
    id: job.id,
    status: job.status,
    stage: job.stage,
    file_name: job.fileName,
    mime_type: job.mimeType,
    page_count: job.pageCount,
    billable_pages: job.billablePages,
    classification: parseJson(job.classificationJson),
    preview_markdown: job.previewMarkdown,
    detected_fields: parseJson(job.detectedFieldsJson),
    selected_fields: parseJson(job.selectedFieldsJson),
    extracted: parseJson(job.extractedJson),
    confidence: parseJson(job.confidenceJson),
    validation: parseJson(job.validationJson),
    custom_field_attempts: parseJson(job.customFieldAttemptsJson),
    ocr_engine: job.ocrEngine,
    llm_model_used: job.llmModelUsed,
    llm_tokens_in: job.llmTokensIn,
    llm_tokens_out: job.llmTokensOut,
    used_fallback: job.usedFallback,
    retry_count: job.retryCount,
    original_deleted_at: job.originalDeletedAt,
    can_reextract: Boolean(job.previewMarkdown) && !['queued', 'processing', 'extracting', 'queued_extract'].includes(job.status),
    can_retry_parse: !job.originalDeletedAt,
    error_code: job.errorCode,
    error_message: job.errorMessage,
    total_processing_ms: job.totalProcessingMs,
    created_at: job.createdAt,
    completed_at: job.completedAt,
  })
}

/** Patch extracted values after review (safe manual correction). */
export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const session = await requireSession()
  const { id } = await ctx.params
  const job = await loadJob(id, session?.user?.organizationId)
  if (!job) {
    return NextResponse.json({ error: { code: 'JOB_NOT_FOUND', message: 'Job not found' } }, { status: 404 })
  }

  if (!['completed', 'review_required'].includes(job.status)) {
    return NextResponse.json(
      { error: { code: 'INVALID_STATE', message: `Cannot edit job in status ${job.status}` } },
      { status: 409 },
    )
  }

  const body = await req.json().catch(() => ({}))
  const patch = body.extracted
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return NextResponse.json(
      { error: { code: 'VALIDATION', message: 'Body must include extracted object' } },
      { status: 400 },
    )
  }

  const current = (parseJson(job.extractedJson) as Record<string, unknown>) || {}
  const next = { ...current, ...patch }
  delete (next as { _confidence?: unknown })._confidence

  const selected = parseJson(job.selectedFieldsJson) as Array<{ name: string; required?: boolean }> | null
  const validation = validateExtraction(next, selected, { manuallyCorrected: true })
  const status = validation.review_required ? 'review_required' : 'completed'

  const updated = await db.job.update({
    where: { id },
    data: {
      extractedJson: JSON.stringify(next),
      validationJson: JSON.stringify(validation),
      status,
      stage: status === 'completed' ? 'done' : 'review_required',
      errorMessage: null,
      errorCode: null,
    },
  })

  if (job.organizationId) {
    await db.auditLog.create({
      data: {
        organizationId: job.organizationId,
        actorId: session?.user?.id,
        actorType: 'user',
        action: 'job.extracted_corrected',
        resourceType: 'job',
        resourceId: id,
        metadataJson: JSON.stringify({ fields: Object.keys(patch) }),
      },
    })
  }

  return NextResponse.json({
    id: updated.id,
    status: updated.status,
    extracted: next,
    validation,
  })
}
