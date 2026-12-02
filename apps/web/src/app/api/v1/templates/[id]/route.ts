import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth, jsonError } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { serializeTemplate } from '@/backend/templates'

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'templates:read')
  if ('error' in result) return withRequestIdHeader(result.error, requestId)

  try {
    const { id } = await ctx.params
    const template = await db.template.findFirst({
      where: { id, organizationId: result.auth.organizationId },
    })
    if (!template) {
      return withRequestIdHeader(jsonError('NOT_FOUND', 'Template not found', 404), requestId)
    }
    return withRequestIdHeader(
      NextResponse.json({ template: serializeTemplate(template) }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/v1/templates/[id]',
      method: 'GET',
      organizationId: result.auth.organizationId,
      defaultMessage: 'Unable to fetch template',
    })
  }
}
