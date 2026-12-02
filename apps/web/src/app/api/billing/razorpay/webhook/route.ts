import { NextRequest, NextResponse } from 'next/server'
import {
  processVerifiedRazorpayWebhook,
  razorpayWebhookConfigured,
  verifyRazorpayWebhookSignature,
  type RazorpayWebhookPayload,
} from '@/backend/billing'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { logger } from '@/backend/logger'
import { buildIpDimension, enforceRateLimit } from '@/backend/rate-limit'

export async function POST(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const rl = await enforceRateLimit({
    policy: 'billing_webhook',
    dimensions: [buildIpDimension(req.headers)],
  })
  if (!rl.ok) return withRequestIdHeader(rl.response, requestId)

  if (!razorpayWebhookConfigured()) {
    return apiErrorResponse({
      code: 'WEBHOOK_SECRET_NOT_CONFIGURED',
      message: 'Razorpay webhook secret not configured',
      status: 503,
      requestId,
    })
  }

  const raw = await req.text()
  const signature = req.headers.get('x-razorpay-signature')
  if (!verifyRazorpayWebhookSignature(raw, signature)) {
    logger.warn('billing_webhook_invalid_signature', {
      request_id: requestId,
      route: '/api/billing/razorpay/webhook',
      method: 'POST',
      error_category: 'webhook_auth',
    })
    return apiErrorResponse({
      code: 'UNAUTHORIZED',
      message: 'Invalid webhook signature',
      status: 401,
      requestId,
    })
  }

  let payload: RazorpayWebhookPayload
  try {
    payload = JSON.parse(raw) as RazorpayWebhookPayload
  } catch {
    return apiErrorResponse({
      code: 'VALIDATION',
      message: 'Invalid JSON',
      status: 400,
      requestId,
    })
  }

  const orgHint =
    payload.payload?.payment?.entity?.notes?.organization_id ??
    payload.payload?.order?.entity?.notes?.organization_id ??
    null

  try {
    const result = await processVerifiedRazorpayWebhook({
      rawBody: raw,
      headerEventId: req.headers.get('x-razorpay-event-id'),
      payload,
    })
    return withRequestIdHeader(
      NextResponse.json({
        ok: true,
        ignored: Boolean(result.ignored),
        already_processed: Boolean(result.alreadyProcessed),
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/billing/razorpay/webhook',
      method: 'POST',
      organizationId: orgHint,
      defaultMessage: 'Unable to process billing webhook',
    })
  }
}
