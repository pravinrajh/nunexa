import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth, jsonError } from '@/backend/api-auth'
import { db } from '@/backend/db'

export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req, 'keys:write')
  if ('error' in result) return result.error
  if (result.auth.kind !== 'session' || result.auth.role !== 'admin') {
    return jsonError('FORBIDDEN', 'Organization admin session required to revoke API keys', 403)
  }

  const { id } = await ctx.params
  const row = await db.apiKey.findFirst({
    where: { id, organizationId: result.auth.organizationId },
  })
  if (!row) return jsonError('NOT_FOUND', 'API key not found', 404)

  await db.apiKey.update({
    where: { id },
    data: { status: 'revoked' },
  })
  await db.auditLog.create({
    data: {
      organizationId: result.auth.organizationId,
      actorId: result.auth.userId,
      actorType: 'user',
      action: 'api_key.revoked',
      resourceType: 'api_key',
      resourceId: id,
      metadataJson: JSON.stringify({ key_prefix: row.keyPrefix }),
    },
  })
  return NextResponse.json({ ok: true, id, status: 'revoked' })
}
