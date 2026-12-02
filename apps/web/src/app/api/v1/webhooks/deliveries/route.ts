import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { requireApiAuth } from '@/backend/api-auth'

/** Recent webhook delivery attempts (session or API key). */
export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, 'webhooks:read')
  if ('error' in result) return result.error

  const rows = await db.webhookDelivery.findMany({
    where: { organizationId: result.auth.organizationId },
    orderBy: { createdAt: 'desc' },
    take: 50,
  })

  return NextResponse.json({
    deliveries: rows.map((r) => ({
      id: r.id,
      job_id: r.jobId,
      webhook_id: r.webhookId,
      event: r.event,
      url: r.url,
      attempt: r.attempt,
      response_code: r.responseCode,
      status: r.status,
      error_message: r.errorMessage,
      created_at: r.createdAt,
    })),
  })
}
