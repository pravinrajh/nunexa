import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth, jsonError } from '@/backend/api-auth'
import { createApiKey, serializeApiKey } from '@/backend/api-keys'
import { db } from '@/backend/db'

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req)
  if ('error' in result) return result.error
  if (result.auth.kind !== 'session') {
    return jsonError('FORBIDDEN', 'List API keys from the Settings UI (session)', 403)
  }

  const keys = await db.apiKey.findMany({
    where: { organizationId: result.auth.organizationId },
    orderBy: { createdAt: 'desc' },
  })
  return NextResponse.json({ api_keys: keys.map(serializeApiKey) })
}

export async function POST(req: NextRequest) {
  const result = await requireApiAuth(req)
  if ('error' in result) return result.error
  if (result.auth.kind !== 'session') {
    return jsonError('FORBIDDEN', 'Create API keys from the Settings UI (session)', 403)
  }

  const body = await req.json().catch(() => ({}))
  const created = await createApiKey(result.auth.organizationId, body.name)
  await db.auditLog.create({
    data: {
      organizationId: result.auth.organizationId,
      actorId: result.auth.kind === 'session' ? result.auth.userId : null,
      actorType: 'user',
      action: 'api_key.created',
      resourceType: 'api_key',
      resourceId: created.id,
      metadataJson: JSON.stringify({ name: created.name, key_prefix: created.key_prefix }),
    },
  })
  return NextResponse.json(
    {
      api_key: created,
      warning: 'Store api_key.api_key now — it will not be shown again.',
    },
    { status: 201 },
  )
}
