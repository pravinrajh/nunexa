import { NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { requirePlatformAdmin } from '@/backend/platform-admin'

export async function GET(req: Request) {
  const requestId = getOrCreateRequestId(req)
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return withRequestIdHeader(gate.error, requestId)

  try {
    let dbOk = false
    try {
      await db.$queryRaw`SELECT 1`
      dbOk = true
    } catch {
      dbOk = false
    }

    const workerUrl = process.env.WORKER_URL || ''
    let workerOk: boolean | null = null
    let workerDetail: string | null = null
    if (workerUrl) {
      try {
        const res = await fetch(`${workerUrl.replace(/\/$/, '')}/health`, {
          signal: AbortSignal.timeout(3000),
        })
        workerOk = res.ok
        workerDetail = `HTTP ${res.status}`
      } catch (e) {
        workerOk = false
        workerDetail = e instanceof Error ? e.message : 'unreachable'
      }
    }

    const queued = await db.job.count({
      where: { status: { in: ['queued', 'queued_extract'] } },
    })
    const stuckish = await db.job.count({
      where: {
        status: { in: ['processing', 'classifying', 'parsing', 'extracting'] },
        createdAt: { lt: new Date(Date.now() - 15 * 60 * 1000) },
        completedAt: null,
      },
    })
    const pendingDeliveries = await db.webhookDelivery.count({
      where: { status: { in: ['pending', 'retrying'] } },
    })

    return withRequestIdHeader(
      NextResponse.json({
        database: dbOk ? 'ok' : 'error',
        worker: workerUrl ? (workerOk ? 'ok' : 'error') : 'unconfigured',
        worker_detail: workerDetail,
        storage_provider: process.env.STORAGE_PROVIDER || 'local',
        queue_queued: queued,
        queue_stale_processing: stuckish,
        webhook_pending: pendingDeliveries,
        checked_at: new Date().toISOString(),
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/platform/health',
      method: 'GET',
      userId: gate.userId,
      defaultMessage: 'Unable to load health',
    })
  }
}
