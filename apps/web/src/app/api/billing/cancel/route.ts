import { NextRequest, NextResponse } from 'next/server'
import { cancelSubscription } from '@/backend/billing'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { getOrgQuotaSnapshot } from '@/backend/quota'
import { requireSession } from '@/backend/session'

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

  try {
    const body = await req.json().catch(() => ({}))
    const subscriptionId = String(body.subscription_id || '').trim()
    if (!subscriptionId) {
      return apiErrorResponse({
        code: 'VALIDATION',
        message: 'subscription_id required',
        status: 400,
        requestId,
      })
    }

    const reason =
      typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 120)
        : 'user_canceled'

    const result = await cancelSubscription({
      subscriptionId,
      organizationId: session.user.organizationId!,
      reason,
      revokeRemainingCredits: false,
      actorId: session.user.id,
    })
    const quota = await getOrgQuotaSnapshot(session.user.organizationId!, session.user.id)

    return withRequestIdHeader(
      NextResponse.json({
        subscription: {
          id: result.subscription.id,
          plan_code: result.subscription.plan.code,
          status: result.subscription.status,
          canceled_at: result.subscription.canceledAt,
          period_end: result.subscription.currentPeriodEnd,
          already_canceled: result.alreadyCanceled,
        },
        quota,
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/billing/cancel',
      method: 'POST',
      organizationId: session.user.organizationId,
      userId: session.user.id,
      defaultMessage: 'Unable to cancel subscription',
    })
  }
}
