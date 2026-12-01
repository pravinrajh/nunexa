import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth, jsonError } from '@/backend/api-auth'
import { db } from '@/backend/db'

export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req)
  if ('error' in result) return result.error
  if (result.auth.kind !== 'session') {
    return jsonError('FORBIDDEN', 'Revoke API keys from the Settings UI (session)', 403)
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
  return NextResponse.json({ ok: true, id, status: 'revoked' })
}
