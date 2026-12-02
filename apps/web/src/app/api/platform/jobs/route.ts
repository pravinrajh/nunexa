import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { requirePlatformAdmin } from '@/backend/platform-admin'

/**
 * Platform job list — metadata only (no extracted payloads / file contents).
 */
export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return withRequestIdHeader(gate.error, requestId)

  try {
    const status = (req.nextUrl.searchParams.get('status') || '').trim()
    const limitRaw = Number(req.nextUrl.searchParams.get('limit') || 50)
    const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.floor(limitRaw))) : 50

    const jobs = await db.job.findMany({
      where: status
        ? status === 'failed'
          ? { status: { in: ['failed', 'canceled', 'cancelled'] } }
          : { status }
        : undefined,
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        organizationId: true,
        status: true,
        stage: true,
        channel: true,
        pageCount: true,
        billablePages: true,
        errorCode: true,
        createdAt: true,
        completedAt: true,
        originalDeletedAt: true,
        totalProcessingMs: true,
        llmModelUsed: true,
        // Intentionally omit fileName / extractedJson / confidenceJson for privacy by default
      },
    })

    return withRequestIdHeader(
      NextResponse.json({
        jobs: jobs.map((j) => ({
          id: j.id,
          organization_id: j.organizationId,
          status: j.status,
          stage: j.stage,
          channel: j.channel,
          page_count: j.pageCount,
          billable_pages: j.billablePages,
          error_code: j.errorCode,
          created_at: j.createdAt,
          completed_at: j.completedAt,
          original_deleted: Boolean(j.originalDeletedAt),
          total_processing_ms: j.totalProcessingMs,
          llm_model_used: j.llmModelUsed,
        })),
        privacy_note: 'File names and extracted field values are omitted from platform job lists.',
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/platform/jobs',
      method: 'GET',
      userId: gate.userId,
      defaultMessage: 'Unable to list jobs',
    })
  }
}
