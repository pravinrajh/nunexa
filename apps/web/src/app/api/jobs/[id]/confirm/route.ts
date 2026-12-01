import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { requireSession } from '@/backend/session'

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const session = await requireSession()
  const { id } = await ctx.params

  const job = await db.job.findFirst({
    where: session?.user?.organizationId
      ? { id, organizationId: session.user.organizationId }
      : { id },
  })
  if (!job) {
    return NextResponse.json({ error: { code: 'JOB_NOT_FOUND', message: 'Job not found' } }, { status: 404 })
  }
  if (job.status !== 'awaiting_selection') {
    return NextResponse.json(
      { error: { code: 'INVALID_STATE', message: `Job is ${job.status}, expected awaiting_selection` } },
      { status: 409 },
    )
  }

  const body = await req.json().catch(() => ({}))
  const selected = Array.isArray(body.selected_fields) ? body.selected_fields : []
  const custom = Array.isArray(body.custom_fields) ? body.custom_fields : []

  if (selected.length === 0 && custom.length === 0) {
    return NextResponse.json(
      { error: { code: 'NO_FIELDS', message: 'Select at least one field' } },
      { status: 400 },
    )
  }

  let templateId = job.templateId
  if (typeof body.template_id === 'string' && body.template_id.trim() && job.organizationId) {
    const tmpl = await db.template.findFirst({
      where: { id: body.template_id.trim(), organizationId: job.organizationId },
    })
    if (!tmpl) {
      return NextResponse.json(
        { error: { code: 'TEMPLATE_NOT_FOUND', message: 'Template not found' } },
        { status: 404 },
      )
    }
    templateId = tmpl.id
  }

  const detected = job.detectedFieldsJson ? JSON.parse(job.detectedFieldsJson) : []
  let selectedDefs = selected.map((name: string) => {
    const hit = Array.isArray(detected) ? detected.find((d: { name: string }) => d.name === name) : null
    return hit ?? { name, type: 'string', required: false, description: name }
  })

  // If a template is attached and no explicit selection overlaps, prefer template field defs
  if (templateId && selected.length > 0) {
    const tmpl = await db.template.findUnique({ where: { id: templateId } })
    if (tmpl?.fieldsJson) {
      try {
        const tfields = JSON.parse(tmpl.fieldsJson) as Array<{
          name: string
          type?: string
          required?: boolean
          description?: string
        }>
        selectedDefs = selected.map((name: string) => {
          const fromT = tfields.find((f) => f.name === name)
          const fromD = Array.isArray(detected)
            ? detected.find((d: { name: string }) => d.name === name)
            : null
          return fromT ?? fromD ?? { name, type: 'string', required: false, description: name }
        })
      } catch {
        /* keep detected defs */
      }
    }
  }

  const customAttempts = custom.map((q: string) => ({ query: String(q), found: false }))

  await db.job.update({
    where: { id },
    data: {
      templateId,
      selectedFieldsJson: JSON.stringify(selectedDefs),
      customFieldAttemptsJson: JSON.stringify(customAttempts),
      status: 'queued_extract',
      stage: 'queued_extract',
      errorMessage: null,
      errorCode: null,
    },
  })

  const workerUrl = process.env.WORKER_URL ?? 'http://localhost:8000'
  fetch(`${workerUrl}/jobs/${id}/process`, { method: 'POST' }).catch(() => {})

  return NextResponse.json({ job_id: id, status: 'queued_extract' }, { status: 202 })
}
