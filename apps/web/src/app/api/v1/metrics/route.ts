import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'

/**
 * Org-scoped AI processing economics overview.
 * Costs are *estimates* from platform rates — not provider invoices.
 */
export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, { anyOf: ['metrics:read', 'usage:read'] })
  if ('error' in result) return withRequestIdHeader(result.error, requestId)

  try {
    const sinceDays = Math.min(90, Math.max(1, Number(req.nextUrl.searchParams.get('days') || 30)))
    const since = new Date(Date.now() - sinceDays * 86400_000)
    const orgId = result.auth.organizationId

    const jobs = await db.job.findMany({
      where: {
        organizationId: orgId,
        guestSessionId: null,
        completedAt: { gte: since },
        status: { in: ['completed', 'failed'] },
      },
      select: {
        id: true,
        status: true,
        billablePages: true,
        pageCount: true,
        totalProcessingMs: true,
        estimatedCostPaise: true,
        llmModelUsed: true,
        usedFallback: true,
        attemptCount: true,
      },
      take: 2000,
      orderBy: { completedAt: 'desc' },
    })

    let totalCost = 0
    let totalPages = 0
    let totalMs = 0
    let completed = 0
    let failed = 0
    let withMs = 0
    const modelCounts: Record<string, number> = {}

    for (const j of jobs) {
      if (j.status === 'completed') completed += 1
      else failed += 1
      const pages = j.billablePages ?? j.pageCount ?? 0
      totalPages += pages
      totalCost += j.estimatedCostPaise ?? 0
      if (typeof j.totalProcessingMs === 'number') {
        totalMs += j.totalProcessingMs
        withMs += 1
      }
      const model = j.llmModelUsed || 'unknown'
      modelCounts[model] = (modelCounts[model] || 0) + 1
    }

    const jobCount = jobs.length
    return withRequestIdHeader(
      NextResponse.json({
        window_days: sinceDays,
        jobs_sampled: jobCount,
        completed,
        failed,
        failure_rate: jobCount ? failed / jobCount : 0,
        total_billable_pages: totalPages,
        avg_processing_ms: withMs ? Math.round(totalMs / withMs) : null,
        estimated_cost_paise: totalCost,
        estimated_cost_inr: totalCost / 100,
        cost_per_job_paise: jobCount ? Math.round(totalCost / jobCount) : null,
        cost_per_page_paise: totalPages ? Math.round(totalCost / totalPages) : null,
        model_usage: modelCounts,
        note: 'estimated_cost_* values are platform estimates — not actual provider charges',
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/v1/metrics',
      method: 'GET',
      organizationId: result.auth.organizationId,
      defaultMessage: 'Unable to load metrics',
    })
  }
}
