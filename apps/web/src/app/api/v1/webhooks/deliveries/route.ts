import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import {
  decodeCreatedAtCursor,
  nextCursorFromRows,
  parseCursorPagination,
} from '@/backend/pagination'

export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, { anyOf: ['webhooks:read', 'webhooks:write'] })
  if ('error' in result) return withRequestIdHeader(result.error, requestId)

  try {
    const { limit, cursor } = parseCursorPagination(req.nextUrl.searchParams)
    const decoded = decodeCreatedAtCursor(cursor)
    const status = req.nextUrl.searchParams.get('status')
    const webhookId = req.nextUrl.searchParams.get('webhook_id')
    const jobId = req.nextUrl.searchParams.get('job_id')

    const rows = await db.webhookDelivery.findMany({
      where: {
        organizationId: result.auth.organizationId,
        ...(status ? { status } : {}),
        ...(webhookId ? { webhookId } : {}),
        ...(jobId ? { jobId } : {}),
        ...(decoded
          ? {
              OR: [
                { createdAt: { lt: decoded.createdAt } },
                { createdAt: decoded.createdAt, id: { lt: decoded.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
    })

    return withRequestIdHeader(
      NextResponse.json({
        deliveries: rows.map((r) => ({
          id: r.id,
          job_id: r.jobId,
          webhook_id: r.webhookId,
          event_type: r.eventType,
          target_url: r.targetUrl,
          status: r.status,
          attempt_count: r.attemptCount,
          max_attempts: r.maxAttempts,
          last_status_code: r.lastStatusCode,
          last_error: r.lastError,
          next_attempt_at: r.nextAttemptAt,
          delivered_at: r.deliveredAt,
          created_at: r.createdAt,
        })),
        next_cursor: nextCursorFromRows(rows, limit),
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/v1/webhooks/deliveries',
      method: 'GET',
      organizationId: result.auth.organizationId,
      defaultMessage: 'Unable to list webhook deliveries',
    })
  }
}
