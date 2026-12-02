import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { requireSession } from '@/backend/session'
import {
  INVOICE_FIELDS,
  INVOICE_STARTER_RULES,
  KYC_FIELDS,
  KYC_STARTER_RULES,
  serializeTemplate,
} from '@/backend/templates'

export async function GET(req: NextRequest) {
  const session = await requireSession()
  if (!session) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' } }, { status: 401 })
  }

  const orgId = session.user.organizationId!
  const seed = req.nextUrl.searchParams.get('seed') === '1'

  if (seed && session.user.role === 'admin') {
    await ensureDefaultTemplates(orgId)
  }

  const templates = await db.template.findMany({
    where: { organizationId: orgId },
    orderBy: [{ documentType: 'asc' }, { name: 'asc' }],
  })

  return NextResponse.json({
    templates: templates.map(serializeTemplate),
  })
}

export async function POST(req: NextRequest) {
  const session = await requireSession()
  if (!session) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' } }, { status: 401 })
  }
  if (session.user.role !== 'admin') {
    return NextResponse.json(
      { error: { code: 'FORBIDDEN', message: 'Organization admin role required to create templates' } },
      { status: 403 },
    )
  }

  const body = await req.json().catch(() => ({}))
  const name = String(body.name || '').trim()
  if (!name) {
    return NextResponse.json({ error: { code: 'VALIDATION', message: 'name is required' } }, { status: 400 })
  }

  const documentType = String(body.document_type || body.documentType || 'invoice').trim() || 'invoice'
  const fields = Array.isArray(body.fields) ? body.fields : []
  const rules = Array.isArray(body.extraction_rules) ? body.extraction_rules : []
  const instructions = body.instructions ? String(body.instructions) : null

  const template = await db.template.create({
    data: {
      organizationId: session.user.organizationId!,
      name,
      documentType,
      fieldsJson: JSON.stringify(fields),
      extractionRulesJson: rules.length ? JSON.stringify(rules) : null,
      instructions,
      isPublished: false,
      version: 1,
    },
  })

  return NextResponse.json({ template: serializeTemplate(template) }, { status: 201 })
}

async function ensureDefaultTemplates(organizationId: string) {
  const existing = await db.template.findMany({
    where: { organizationId },
    select: { documentType: true, name: true },
  })
  const hasInvoice = existing.some((t) => t.documentType === 'invoice' || /invoice/i.test(t.name))
  const hasKyc = existing.some((t) => t.documentType === 'kyc' || /kyc/i.test(t.name))

  if (!hasInvoice) {
    await db.template.create({
      data: {
        organizationId,
        name: 'Invoice (GST)',
        documentType: 'invoice',
        fieldsJson: JSON.stringify(INVOICE_FIELDS),
        extractionRulesJson: JSON.stringify(INVOICE_STARTER_RULES),
        instructions: 'India GST tax invoice — extract header totals.',
        isPublished: true,
        version: 1,
      },
    })
  }
  if (!hasKyc) {
    await db.template.create({
      data: {
        organizationId,
        name: 'KYC ID',
        documentType: 'kyc',
        fieldsJson: JSON.stringify(KYC_FIELDS),
        extractionRulesJson: JSON.stringify(KYC_STARTER_RULES),
        instructions: 'Aadhaar / PAN / Passport style ID extract.',
        isPublished: true,
        version: 1,
      },
    })
  }
}
