import { NextRequest, NextResponse } from 'next/server'
import {
  activateSubscription,
  isLocalTestBillingAllowed,
  razorpayConfigured,
} from '@/backend/billing'
import { db } from '@/backend/db'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { getOrgQuotaSnapshot } from '@/backend/quota'
import { buildIpDimension, enforceRateLimit } from '@/backend/rate-limit'
import { requireSession } from '@/backend/session'

/**
 * Confirm payment after Razorpay Checkout success, or complete local test checkout (dev only).
 * Body: { order_id, payment_id?, signature? } — in non-production test_mode payment_id/signature optional.
 */
export async function POST(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const session = await requireSession()
  if (!session) {
    return apiErrorResponse({
      code: 'UNAUTHORIZED',
      message: 'Sign in required',
      status: 401,
      requestId,
    })
  }
  if (session.user.role !== 'admin') {
    return apiErrorResponse({
      code: 'FORBIDDEN',
      message: 'Organization admin role required for billing',
      status: 403,
      requestId,
    })
  }

  const rl = await enforceRateLimit({
    policy: 'billing_confirm',
    dimensions: [
      buildIpDimension(req.headers),
      { scope: 'user', value: session.user.id },
      { scope: 'org', value: session.user.organizationId! },
    ],
  })
  if (!rl.ok) return withRequestIdHeader(rl.response, requestId)

  if (!razorpayConfigured() && !isLocalTestBillingAllowed()) {
    return apiErrorResponse({
      code: 'BILLING_UNAVAILABLE',
      message: 'Payment gateway is not configured',
      status: 503,
      requestId,
    })
  }

  try {
    const body = await req.json().catch(() => ({}))
    const orderId = String(body.order_id || '').trim()
    if (!orderId) {
      return apiErrorResponse({
        code: 'VALIDATION',
        message: 'order_id required',
        status: 400,
        requestId,
      })
    }

    const pending = await db.subscription.findFirst({
      where: { razorpayOrderId: orderId, organizationId: session.user.organizationId! },
    })
    if (!pending) {
      return apiErrorResponse({
        code: 'NOT_FOUND',
        message: 'Order not found',
        status: 404,
        requestId,
      })
    }

    if (razorpayConfigured() && (!body.payment_id || !body.signature)) {
      return apiErrorResponse({
        code: 'VALIDATION',
        message: 'payment_id and signature required',
        status: 400,
        requestId,
      })
    }

    const { subscription: sub, alreadyProcessed } = await activateSubscription({
      orderId,
      organizationId: session.user.organizationId!,
      paymentId: typeof body.payment_id === 'string' ? body.payment_id : undefined,
      signature: typeof body.signature === 'string' ? body.signature : undefined,
    })

    const quota = await getOrgQuotaSnapshot(session.user.organizationId!, session.user.id)

    return withRequestIdHeader(
      NextResponse.json({
        subscription: {
          id: sub.id,
          plan_code: sub.plan.code,
          purchase_kind: sub.purchaseKind,
          status: sub.status,
          pages_remaining: sub.pagesRemainingMonth,
          period_end: sub.currentPeriodEnd,
          test_mode: isLocalTestBillingAllowed(),
          already_processed: alreadyProcessed,
        },
        quota,
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/billing/confirm',
      method: 'POST',
      organizationId: session.user.organizationId,
      userId: session.user.id,
      defaultMessage: 'Unable to confirm subscription payment',
    })
  }
}
