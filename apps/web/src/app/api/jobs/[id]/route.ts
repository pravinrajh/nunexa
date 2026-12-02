import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { findInvoiceBusinessDuplicate } from '@/backend/duplicates'
import { requireAuthorizedJob } from '@/backend/job-access'
import { assertCapability } from '@/backend/rbac'
import { validateExtraction } from '@/backend/validation'

function parseJson(raw: string | null) {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { id } = await ctx.params
  const access = await requireAuthorizedJob(id)
  if ('error' in access) return access.error
  const { job } = access

  const confidence = parseJson(job.confidenceJson) as Record<string, unknown> | null
  const extracted = parseJson(job.extractedJson) as Record<string, unknown> | null
  const validation =
    parseJson(job.validationJson) ||
    (confidence && typeof confidence === 'object' ? confidence._validation ?? null : null)

  let businessDuplicate = null
  if (job.organizationId && ['completed', 'review_required'].includes(job.status) && extracted) {
    businessDuplicate = await findInvoiceBusinessDuplicate({
      organizationId: job.organizationId,
      extracted,
      excludeJobId: job.id,
    })
  }

  return NextResponse.json({
    id: job.id,
    status: job.status,
    stage: job.stage,
    file_name: job.fileName,
    mime_type: job.mimeType,
    page_count: job.pageCount,
    billable_pages: job.billablePages,
    content_sha256: job.contentSha256 ?? null,
    classification: parseJson(job.classificationJson),
    preview_markdown: job.previewMarkdown,
    detected_fields: parseJson(job.detectedFieldsJson),
    selected_fields: parseJson(job.selectedFieldsJson),
    extracted,
    validation,
    confidence,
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
    ...(businessDuplicate
      ? {
          business_duplicate: {
            prior_job_id: businessDuplicate.id,
            prior_file_name: businessDuplicate.file_name,
            prior_created_at: businessDuplicate.created_at,
            match: businessDuplicate.match,
            invoice_number: businessDuplicate.invoice_number,
            message:
              'Possible duplicate invoice (same number + GSTIN/vendor) already extracted for this organisation.',
          },
        }
      : {}),
  })
}

/** Patch extracted values after review (safe manual correction). */
export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { id } = await ctx.params
  const access = await requireAuthorizedJob(id)
  if ('error' in access) return access.error
  const { job, actor } = access

  if (actor.kind === 'org') {
    const cap = assertCapability(actor.role, 'jobs.write')
    if (!cap.ok) {
      return NextResponse.json({ error: { code: cap.code, message: cap.message } }, { status: 403 })
    }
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
        actorId: actor.kind === 'org' ? actor.userId : null,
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
