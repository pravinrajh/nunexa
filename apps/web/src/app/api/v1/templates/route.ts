import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth, jsonError } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { serializeTemplate } from '@/backend/templates'

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, 'templates:read')
  if ('error' in result) return result.error

  const templates = await db.template.findMany({
    where: { organizationId: result.auth.organizationId },
    orderBy: [{ documentType: 'asc' }, { name: 'asc' }],
  })
  return NextResponse.json({ templates: templates.map(serializeTemplate) })
}

export async function POST(req: NextRequest) {
  const result = await requireApiAuth(req)
  if ('error' in result) return result.error
  if (result.auth.kind === 'api_key' && !result.auth.scopes.has('templates:write')) {
    return jsonError('FORBIDDEN', 'Missing scope: templates:write', 403)
  }

  const body = await req.json().catch(() => ({}))
  const name = String(body.name || '').trim()
  if (!name) return jsonError('VALIDATION', 'name is required', 400)

  const template = await db.template.create({
    data: {
      organizationId: result.auth.organizationId,
      name,
      documentType: String(body.document_type || 'invoice'),
      fieldsJson: JSON.stringify(Array.isArray(body.fields) ? body.fields : []),
      extractionRulesJson: Array.isArray(body.extraction_rules)
        ? JSON.stringify(body.extraction_rules)
        : null,
      instructions: body.instructions ? String(body.instructions) : null,
      isPublished: false,
      version: 1,
    },
  })
  return NextResponse.json({ template: serializeTemplate(template) }, { status: 201 })
}
