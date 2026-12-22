import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { requireInternalAuth } from '@/backend/internal-auth'
import { purgeExpiredExtractions, purgeExpiredOriginals, sweepStuckJobs } from '@/backend/ops'
import { runFinancialReconciliation } from '@/backend/reconciliation'
import { processWebhookDeliveryBatch } from '@/backend/webhook-outbox'

/** Cron / operator: stuck sweeper + retention purge + delayed original delete + webhook outbox + reconciliation. */
export async function POST(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const authError = requireInternalAuth(req)
  if (authError) return withRequestIdHeader(authError, requestId)

  try {
    const body = await req.json().catch(() => ({}))
    const actions = Array.isArray(body.actions) ? body.actions : ['sweep', 'retention', 'originals', 'webhooks']
    const result: Record<string, unknown> = {}

    if (actions.includes('sweep')) {
      result.sweep = await sweepStuckJobs(
        typeof body.stuck_minutes === 'number' ? body.stuck_minutes : undefined,
      )
    }
    if (actions.includes('retention')) {
      result.retention = await purgeExpiredExtractions()
    }
    if (actions.includes('originals')) {
      result.originals = await purgeExpiredOriginals(
        typeof body.original_ttl_hours === 'number' ? body.original_ttl_hours : undefined,
      )
    }
    if (actions.includes('webhooks')) {
      result.webhooks = await processWebhookDeliveryBatch(
        typeof body.webhook_batch_size === 'number' ? body.webhook_batch_size : 40,
      )
    }
    if (actions.includes('reconcile')) {
      result.reconciliation = await runFinancialReconciliation({
        executeRepair: body.execute_repair === true,
        operatorReason:
          typeof body.operator_reason === 'string' ? body.operator_reason : undefined,
        targetResourceIds: Array.isArray(body.target_resource_ids)
          ? body.target_resource_ids.map(String)
          : undefined,
      })
    }
    if (actions.includes('overview')) {
      result.overview = await buildOpsOverview()
    }

    return withRequestIdHeader(NextResponse.json({ ok: true, ...result }), requestId)
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/internal/ops',
      method: 'POST',
      defaultMessage: 'Internal maintenance task failed',
    })
  }
}

export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const authError = requireInternalAuth(req)
  if (authError) return withRequestIdHeader(authError, requestId)

  try {
    const sweep = await sweepStuckJobs()
    const retention = await purgeExpiredExtractions()
    const originals = await purgeExpiredOriginals()
    const webhooks = await processWebhookDeliveryBatch(40)
    const reconciliation = await runFinancialReconciliation({ executeRepair: false })
    const overview = await buildOpsOverview()
    return withRequestIdHeader(
      NextResponse.json({ ok: true, sweep, retention, originals, webhooks, reconciliation, overview }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/internal/ops',
      method: 'GET',
      defaultMessage: 'Internal maintenance task failed',
    })
  }
}

async function buildOpsOverview() {
  const activeStatuses = ['uploading', 'queued', 'processing', 'classifying', 'parsing', 'queued_extract', 'extracting']
  const [
    jobsActive,
    jobsFailed24h,
    deliveriesPending,
    deliveriesDead,
    webhooksDisabled,
  ] = await Promise.all([
    db.job.count({ where: { status: { in: activeStatuses } } }),
    db.job.count({
      where: {
        status: 'failed',
        completedAt: { gte: new Date(Date.now() - 24 * 3600_000) },
      },
    }),
    db.webhookDelivery.count({ where: { status: { in: ['pending', 'failed'] } } }),
    db.webhookDelivery.count({ where: { status: 'dead' } }),
    db.webhook.count({ where: { status: 'disabled' } }),
  ])
  return {
    jobs_active: jobsActive,
    jobs_failed_24h: jobsFailed24h,
    webhook_deliveries_pending: deliveriesPending,
    webhook_deliveries_dead: deliveriesDead,
    webhooks_disabled: webhooksDisabled,
    note: 'Counts are operational signals — do not include document contents',
  }
}
