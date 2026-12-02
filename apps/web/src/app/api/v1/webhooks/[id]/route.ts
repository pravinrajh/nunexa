import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth, jsonError } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { getOrCreateRequestId, withRequestIdHeader } from '@/backend/http'
import { serializeWebhook } from '@/backend/webhooks'

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'webhooks:write')
  if ('error' in result) return withRequestIdHeader(result.error, requestId)

  const { id } = await ctx.params
  const row = await db.webhook.findFirst({
    where: { id, organizationId: result.auth.organizationId },
  })
  if (!row) return withRequestIdHeader(jsonError('NOT_FOUND', 'Webhook not found', 404), requestId)

  const body = await req.json().catch(() => ({}))
  const data: { status?: string; consecutiveFailures?: number; events?: string } = {}
  if (body.status === 'active' || body.status === 'disabled') {
    data.status = body.status
    if (body.status === 'active') data.consecutiveFailures = 0
  }
  if (Array.isArray(body.events)) {
    data.events = body.events.map(String).join(',')
  }
  if (!Object.keys(data).length) {
    return withRequestIdHeader(jsonError('VALIDATION', 'Provide status and/or events', 400), requestId)
  }

  const updated = await db.webhook.update({ where: { id }, data })
  return withRequestIdHeader(NextResponse.json({ webhook: serializeWebhook(updated) }), requestId)
}

export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req, 'webhooks:write')
  if ('error' in result) return result.error

  const { id } = await ctx.params
  const row = await db.webhook.findFirst({
    where: { id, organizationId: result.auth.organizationId },
  })
  if (!row) return jsonError('NOT_FOUND', 'Webhook not found', 404)

  await db.webhook.delete({ where: { id } })
  return NextResponse.json({ ok: true })
}
