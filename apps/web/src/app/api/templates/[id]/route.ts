import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { requireSession } from '@/backend/session'
import { serializeTemplate } from '@/backend/templates'

async function loadOwned(id: string, organizationId: string) {
  return db.template.findFirst({ where: { id, organizationId } })
}

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const session = await requireSession()
  if (!session) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' } }, { status: 401 })
  }
  const { id } = await ctx.params
  const row = await loadOwned(id, session.user.organizationId!)
  if (!row) {
    return NextResponse.json({ error: { code: 'TEMPLATE_NOT_FOUND', message: 'Not found' } }, { status: 404 })
  }
  return NextResponse.json({ template: serializeTemplate(row) })
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const session = await requireSession()
  if (!session) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' } }, { status: 401 })
  }
  if (session.user.role !== 'admin') {
    return NextResponse.json(
      { error: { code: 'FORBIDDEN', message: 'Organization admin role required to update templates' } },
      { status: 403 },
    )
  }
  const { id } = await ctx.params
  const row = await loadOwned(id, session.user.organizationId!)
  if (!row) {
    return NextResponse.json({ error: { code: 'TEMPLATE_NOT_FOUND', message: 'Not found' } }, { status: 404 })
  }
  if (row.isPublished) {
    return NextResponse.json(
      {
        error: {
          code: 'TEMPLATE_LOCKED',
          message: 'Published templates are immutable. Create a new draft or duplicate.',
        },
      },
      { status: 409 },
    )
  }

  const body = await req.json().catch(() => ({}))
  const data: {
    name?: string
    documentType?: string
    fieldsJson?: string
    extractionRulesJson?: string | null
    instructions?: string | null
  } = {}

  if (body.name != null) data.name = String(body.name).trim() || row.name
  if (body.document_type != null || body.documentType != null) {
    data.documentType = String(body.document_type ?? body.documentType).trim() || row.documentType
  }
  if (Array.isArray(body.fields)) data.fieldsJson = JSON.stringify(body.fields)
  if (body.extraction_rules !== undefined) {
    data.extractionRulesJson = Array.isArray(body.extraction_rules)
      ? JSON.stringify(body.extraction_rules)
      : null
  }
  if (body.instructions !== undefined) {
    data.instructions = body.instructions == null ? null : String(body.instructions)
  }

  const updated = await db.template.update({ where: { id }, data })
  return NextResponse.json({ template: serializeTemplate(updated) })
}

export async function DELETE(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const session = await requireSession()
  if (!session) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' } }, { status: 401 })
  }
  if (session.user.role !== 'admin') {
    return NextResponse.json(
      { error: { code: 'FORBIDDEN', message: 'Organization admin role required to delete templates' } },
      { status: 403 },
    )
  }
  const { id } = await ctx.params
  const row = await loadOwned(id, session.user.organizationId!)
  if (!row) {
    return NextResponse.json({ error: { code: 'TEMPLATE_NOT_FOUND', message: 'Not found' } }, { status: 404 })
  }
  await db.template.delete({ where: { id } })
  return NextResponse.json({ ok: true })
}
