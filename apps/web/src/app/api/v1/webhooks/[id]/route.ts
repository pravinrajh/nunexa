import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth, jsonError } from '@/backend/api-auth'
import { db } from '@/backend/db'

export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req)
  if ('error' in result) return result.error

  const { id } = await ctx.params
  const row = await db.webhook.findFirst({
    where: { id, organizationId: result.auth.organizationId },
  })
  if (!row) return jsonError('NOT_FOUND', 'Webhook not found', 404)

  await db.webhook.delete({ where: { id } })
  return NextResponse.json({ ok: true })
}
