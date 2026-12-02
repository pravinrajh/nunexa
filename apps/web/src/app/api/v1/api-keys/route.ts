import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth } from '@/backend/api-auth'
import { createApiKey, serializeApiKey } from '@/backend/api-keys'
import { db } from '@/backend/db'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'

export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'keys:read')
  if ('error' in result) return withRequestIdHeader(result.error, requestId)
  if (result.auth.kind !== 'session' || result.auth.role !== 'admin') {
    return apiErrorResponse({
      code: 'FORBIDDEN',
      message: 'Organization admin session required to list API keys',
      status: 403,
      requestId,
    })
  }

  try {
    const keys = await db.apiKey.findMany({
      where: { organizationId: result.auth.organizationId },
      orderBy: { createdAt: 'desc' },
    })
    return withRequestIdHeader(
      NextResponse.json({ api_keys: keys.map(serializeApiKey) }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/v1/api-keys',
      method: 'GET',
      organizationId: result.auth.organizationId,
      userId: result.auth.userId,
      defaultMessage: 'Unable to list API keys',
    })
  }
}

export async function POST(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'keys:write', {
    rateLimitPolicy: 'api_key_manage',
  })
  if ('error' in result) return withRequestIdHeader(result.error, requestId)
  if (result.auth.kind !== 'session' || result.auth.role !== 'admin') {
    return apiErrorResponse({
      code: 'FORBIDDEN',
      message: 'Organization admin session required to create API keys',
      status: 403,
      requestId,
    })
  }

  try {
    const body = await req.json().catch(() => ({}))
    const created = await createApiKey(result.auth.organizationId, body.name, body.scopes)

    await db.auditLog.create({
      data: {
        organizationId: result.auth.organizationId,
        actorId: result.auth.userId,
        actorType: 'user',
        action: 'api_key.created',
        resourceType: 'api_key',
        resourceId: created.id,
        metadataJson: JSON.stringify({
          name: created.name,
          key_prefix: created.key_prefix,
          scopes: created.scopes,
        }),
      },
    })

    return withRequestIdHeader(
      NextResponse.json(
        {
          api_key: created,
          warning: 'Store api_key.api_key now — it will not be shown again.',
        },
        { status: 201 },
      ),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/v1/api-keys',
      method: 'POST',
      organizationId: result.auth.organizationId,
      userId: result.auth.userId,
      defaultMessage: 'Unable to create API key',
    })
  }
}
