import { NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { requirePlatformAdmin } from '@/backend/platform-admin'

/** Cross-tenant platform KPIs for /admin. No document payloads. */
export async function GET(req: Request) {
  const requestId = getOrCreateRequestId(req)
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return withRequestIdHeader(gate.error, requestId)

  try {
    const [
      users,
      orgs,
      jobs,
      completed,
      failed,
      awaiting,
      activeSubs,
      apiKeys,
      webhooks,
      deliveriesPending,
      deliveriesDead,
    ] = await Promise.all([
      db.user.count(),
      db.organization.count(),
      db.job.count(),
      db.job.count({ where: { status: 'completed' } }),
      db.job.count({ where: { status: { in: ['failed', 'canceled', 'cancelled'] } } }),
      db.job.count({ where: { status: 'awaiting_selection' } }),
      db.subscription.count({ where: { status: { in: ['active', 'authenticated', 'created'] } } }),
      db.apiKey.count({ where: { status: 'active' } }),
      db.webhook.count({ where: { status: 'active' } }),
      db.webhookDelivery.count({ where: { status: { in: ['pending', 'retrying'] } } }),
      db.webhookDelivery.count({ where: { status: 'dead' } }),
    ])

    const recentPayments = await db.paymentEvent.findMany({
      orderBy: { createdAt: 'desc' },
      take: 10,
      select: {
        id: true,
        eventType: true,
        status: true,
        organizationId: true,
        createdAt: true,
        providerEventId: true,
        amountPaise: true,
        currency: true,
      },
    })

    return withRequestIdHeader(
      NextResponse.json({
        users_total: users,
        organizations_total: orgs,
        jobs_total: jobs,
        jobs_completed: completed,
        jobs_failed: failed,
        jobs_awaiting_review: awaiting,
        subscriptions_active_ish: activeSubs,
        api_keys_active: apiKeys,
        webhooks_active: webhooks,
        webhook_deliveries_pending: deliveriesPending,
        webhook_deliveries_dead: deliveriesDead,
        recent_payment_events: recentPayments.map((p) => ({
          id: p.id,
          event_type: p.eventType,
          status: p.status,
          organization_id: p.organizationId,
          provider_event_id: p.providerEventId,
          amount_paise: p.amountPaise,
          currency: p.currency,
          created_at: p.createdAt,
        })),
        note: 'Amounts shown only when present on PaymentEvent rows — no invented revenue totals.',
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/platform/overview',
      method: 'GET',
      userId: gate.userId,
      defaultMessage: 'Unable to load platform overview',
    })
  }
}
