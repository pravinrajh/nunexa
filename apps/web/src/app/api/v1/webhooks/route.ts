import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { generateWebhookSecret, serializeWebhook } from '@/backend/webhooks'
import { SsrfBlockedError, validateWebhookUrl } from '@/backend/ssrf'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'

export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, { anyOf: ['webhooks:read', 'webhooks:write'] })
  if ('error' in result) return withRequestIdHeader(result.error, requestId)

  try {
    const rows = await db.webhook.findMany({
      where: { organizationId: result.auth.organizationId },
      orderBy: { createdAt: 'desc' },
    })
    return withRequestIdHeader(
      NextResponse.json({ webhooks: rows.map(serializeWebhook) }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/v1/webhooks',
      method: 'GET',
      organizationId: result.auth.organizationId,
      defaultMessage: 'Unable to list webhooks',
    })
  }
}

export async function POST(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'webhooks:write', {
    rateLimitPolicy: 'webhook_register',
  })
  if ('error' in result) return withRequestIdHeader(result.error, requestId)

  try {
    const body = await req.json().catch(() => ({}))
    const url = String(body.url || '').trim()
    if (!url) {
      return apiErrorResponse({
        code: 'VALIDATION',
        message: 'url is required',
        status: 400,
        requestId,
      })
    }
    try {
      await validateWebhookUrl(url)
    } catch (e) {
      const msg = e instanceof SsrfBlockedError ? e.message : 'Invalid webhook URL'
      return apiErrorResponse({
        code: 'VALIDATION',
        message: msg,
        status: 400,
        requestId,
      })
    }

    const events = Array.isArray(body.events)
      ? body.events.join(',')
      : String(
          body.events ||
            'extraction.completed,extraction.failed,extraction.review_required',
        )

    const secret =
      typeof body.secret === 'string' && body.secret.trim()
        ? body.secret.trim()
        : generateWebhookSecret()

    const row = await db.webhook.create({
      data: {
        organizationId: result.auth.organizationId,
        url,
        secret,
        events,
        status: 'active',
      },
    })

    return withRequestIdHeader(
      NextResponse.json(
        {
          webhook: {
            ...serializeWebhook(row),
            secret, // show once
          },
          warning: 'Store webhook.secret now — it is used to verify X-Signature.',
        },
        { status: 201 },
      ),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/v1/webhooks',
      method: 'POST',
      organizationId: result.auth.organizationId,
      defaultMessage: 'Unable to register webhook',
    })
  }
}
