import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { requirePlatformAdmin } from '@/backend/platform-admin'

/** Cross-tenant payment event inbox for /admin/payments. No raw provider payloads. */
export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return withRequestIdHeader(gate.error, requestId)

  try {
    const status = (req.nextUrl.searchParams.get('status') || '').trim()
    const limitRaw = Number(req.nextUrl.searchParams.get('limit') || 50)
    const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.floor(limitRaw))) : 50

    const rows = await db.paymentEvent.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        provider: true,
        providerEventId: true,
        eventType: true,
        organizationId: true,
        razorpayOrderId: true,
        razorpayPaymentId: true,
        amountPaise: true,
        currency: true,
        status: true,
        attempts: true,
        failureCode: true,
        failureReason: true,
        processedAt: true,
        createdAt: true,
      },
    })

    return withRequestIdHeader(
      NextResponse.json({
        payments: rows.map((p) => ({
          id: p.id,
          provider: p.provider,
          provider_event_id: p.providerEventId,
          event_type: p.eventType,
          organization_id: p.organizationId,
          razorpay_order_id: p.razorpayOrderId,
          razorpay_payment_id: p.razorpayPaymentId,
          amount_paise: p.amountPaise,
          currency: p.currency,
          status: p.status,
          attempts: p.attempts,
          failure_code: p.failureCode,
          failure_reason: p.failureReason,
          processed_at: p.processedAt,
          created_at: p.createdAt,
        })),
        note: 'PaymentEvent inbox only — amounts shown when present; no invented revenue totals.',
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/platform/payments',
      method: 'GET',
      userId: gate.userId,
      defaultMessage: 'Unable to load payment events',
    })
  }
}
