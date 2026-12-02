import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth, jsonError } from '@/backend/api-auth'
import { getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { retryWebhookDelivery } from '@/backend/webhook-outbox'

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'webhooks:write')
  if ('error' in result) return withRequestIdHeader(result.error, requestId)

  try {
    const { id } = await ctx.params
    const outcome = await retryWebhookDelivery(id, result.auth.organizationId)
    if (outcome === null) {
      return withRequestIdHeader(jsonError('NOT_FOUND', 'Delivery not found', 404), requestId)
    }
    return withRequestIdHeader(
      NextResponse.json({
        ok: true,
        result: typeof outcome === 'string' ? outcome : 'retried',
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/v1/webhooks/deliveries/[id]/retry',
      method: 'POST',
      organizationId: result.auth.organizationId,
      defaultMessage: 'Unable to retry webhook delivery',
    })
  }
}
