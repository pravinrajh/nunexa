import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { requireSession } from '@/backend/session'
import { serializeTemplate } from '@/backend/templates'

export async function POST(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const session = await requireSession()
  if (!session) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' } }, { status: 401 })
  }
  if (session.user.role !== 'admin') {
    return NextResponse.json(
      { error: { code: 'FORBIDDEN', message: 'Organization admin role required to publish templates' } },
      { status: 403 },
    )
  }
  const { id } = await ctx.params
  const row = await db.template.findFirst({
    where: { id, organizationId: session.user.organizationId! },
  })
  if (!row) {
    return NextResponse.json({ error: { code: 'TEMPLATE_NOT_FOUND', message: 'Not found' } }, { status: 404 })
  }

  const fields = (() => {
    try {
      return JSON.parse(row.fieldsJson)
    } catch {
      return []
    }
  })()
  if (!Array.isArray(fields) || fields.length === 0) {
    return NextResponse.json(
      { error: { code: 'VALIDATION', message: 'Add at least one field before publishing' } },
      { status: 400 },
    )
  }

  const updated = await db.template.update({
    where: { id },
    data: {
      isPublished: true,
      version: row.isPublished ? row.version + 1 : row.version,
    },
  })

  return NextResponse.json({ template: serializeTemplate(updated) })
}
