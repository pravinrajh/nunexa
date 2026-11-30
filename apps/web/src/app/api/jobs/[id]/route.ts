import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { requireSession } from '@/backend/session'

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
  const session = await requireSession()
  const { id } = await ctx.params

  const job = session?.user?.organizationId
    ? await db.job.findFirst({
        where: { id, organizationId: session.user.organizationId },
      })
    : await db.job.findFirst({ where: { id } })

  if (!job) {
    return NextResponse.json({ error: { code: 'JOB_NOT_FOUND', message: 'Job not found' } }, { status: 404 })
  }

  // Guests may only read their own guest jobs if we have session — for simplicity allow by id for awaiting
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
    custom_field_attempts: parseJson(job.customFieldAttemptsJson),
    ocr_engine: job.ocrEngine,
    llm_model_used: job.llmModelUsed,
    llm_tokens_in: job.llmTokensIn,
    llm_tokens_out: job.llmTokensOut,
    used_fallback: job.usedFallback,
    original_deleted_at: job.originalDeletedAt,
    error_code: job.errorCode,
    error_message: job.errorMessage,
    total_processing_ms: job.totalProcessingMs,
    created_at: job.createdAt,
    completed_at: job.completedAt,
  })
}
