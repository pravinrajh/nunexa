import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { requireSession } from '@/backend/session'

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const session = await requireSession()
  if (!session) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' } }, { status: 401 })
  }

  const { id } = await ctx.params
  const job = await db.job.findFirst({
    where: { id, organizationId: session.user.organizationId },
  })
  if (!job) {
    return NextResponse.json({ error: { code: 'JOB_NOT_FOUND', message: 'Job not found' } }, { status: 404 })
  }

  let classification: unknown = null
  if (job.classificationJson) {
    try {
      classification = JSON.parse(job.classificationJson)
    } catch {
      classification = null
    }
  }

  return NextResponse.json({
    id: job.id,
    status: job.status,
    stage: job.stage,
    file_name: job.fileName,
    mime_type: job.mimeType,
    page_count: job.pageCount,
    billable_pages: job.billablePages,
    classification,
    preview_markdown: job.previewMarkdown,
    ocr_engine: job.ocrEngine,
    error_code: job.errorCode,
    error_message: job.errorMessage,
    total_processing_ms: job.totalProcessingMs,
    created_at: job.createdAt,
    completed_at: job.completedAt,
  })
}
