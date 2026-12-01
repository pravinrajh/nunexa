import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth, jsonError } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { generateWebhookSecret, serializeWebhook } from '@/backend/webhooks'

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req)
  if ('error' in result) return result.error

  const rows = await db.webhook.findMany({
    where: { organizationId: result.auth.organizationId },
    orderBy: { createdAt: 'desc' },
  })
  return NextResponse.json({ webhooks: rows.map(serializeWebhook) })
}

export async function POST(req: NextRequest) {
  const result = await requireApiAuth(req)
  if ('error' in result) return result.error
  if (result.auth.kind === 'api_key' && !result.auth.scopes.has('webhooks:write')) {
    return jsonError('FORBIDDEN', 'Missing scope: webhooks:write', 403)
  }

  const body = await req.json().catch(() => ({}))
  const url = String(body.url || '').trim()
  if (!url || !/^https?:\/\//i.test(url)) {
    return jsonError('VALIDATION', 'url must be http(s)', 400)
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

  return NextResponse.json(
    {
      webhook: {
        ...serializeWebhook(row),
        secret, // show once
      },
      warning: 'Store webhook.secret now — it is used to verify X-Signature.',
    },
    { status: 201 },
  )
}
