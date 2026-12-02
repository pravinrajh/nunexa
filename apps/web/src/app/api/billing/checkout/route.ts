import { NextRequest, NextResponse } from 'next/server'
import { createCheckoutOrder } from '@/backend/billing'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { buildIpDimension, enforceRateLimit } from '@/backend/rate-limit'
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

  const rl = await enforceRateLimit({
    policy: 'billing_checkout',
    dimensions: [
      buildIpDimension(req.headers),
      { scope: 'user', value: session.user.id },
      { scope: 'org', value: session.user.organizationId! },
    ],
  })
  if (!rl.ok) return withRequestIdHeader(rl.response, requestId)

  const body = await req.json().catch(() => ({}))
  const planCode = String(body.plan_code || 'starter').toLowerCase()
  const idempotencyKey =
    req.headers.get('idempotency-key')?.trim() ||
    (typeof body.idempotency_key === 'string' ? body.idempotency_key.trim() : null)

  try {
    const order = await createCheckoutOrder(session.user.organizationId!, planCode, {
      idempotencyKey,
    })
    return withRequestIdHeader(NextResponse.json({ checkout: order }, { status: 201 }), requestId)
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/billing/checkout',
      method: 'POST',
      organizationId: session.user.organizationId,
      userId: session.user.id,
      defaultMessage: 'Unable to create billing checkout order',
      statusMap: {
        VALIDATION: 400,
        BILLING_UNAVAILABLE: 503,
        RAZORPAY_ERROR: 502,
      },
    })
  }
}
