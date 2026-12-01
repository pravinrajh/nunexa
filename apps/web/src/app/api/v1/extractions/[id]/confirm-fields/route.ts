import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth, jsonError } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { serializeExtraction } from '@/backend/jobs-public'

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req, 'extract:write')
  if ('error' in result) return result.error
  const { id } = await ctx.params

  const job = await db.job.findFirst({
    where: { id, organizationId: result.auth.organizationId },
  })
  if (!job) return jsonError('JOB_NOT_FOUND', 'Job not found', 404)
  if (job.status !== 'awaiting_selection') {
    return jsonError('INVALID_STATE', `Job is ${job.status}, expected awaiting_selection`, 409)
  }

  const body = await req.json().catch(() => ({}))
  const selected = Array.isArray(body.selected_fields) ? body.selected_fields : []
  const custom = Array.isArray(body.custom_fields) ? body.custom_fields : []
  if (selected.length === 0 && custom.length === 0) {
    return jsonError('NO_FIELDS', 'Select at least one field', 400)
  }

  const detected = job.detectedFieldsJson ? JSON.parse(job.detectedFieldsJson) : []
  let selectedDefs = selected.map((name: string) => {
    const hit = Array.isArray(detected) ? detected.find((d: { name: string }) => d.name === name) : null
    return hit ?? { name, type: 'string', required: false, description: name }
  })

  if (job.templateId) {
    const tmpl = await db.template.findUnique({ where: { id: job.templateId } })
    if (tmpl?.fieldsJson) {
      try {
        const tfields = JSON.parse(tmpl.fieldsJson) as Array<{ name: string }>
        selectedDefs = selected.map((name: string) => {
          const fromT = tfields.find((f) => f.name === name)
          const fromD = Array.isArray(detected)
            ? detected.find((d: { name: string }) => d.name === name)
            : null
          return fromT ?? fromD ?? { name, type: 'string', required: false }
        })
      } catch {
        /* keep */
      }
    }
  }

  await db.job.update({
    where: { id },
    data: {
      selectedFieldsJson: JSON.stringify(selectedDefs),
      customFieldAttemptsJson: JSON.stringify(custom.map((q: string) => ({ query: String(q), found: false }))),
      status: 'queued_extract',
      stage: 'queued_extract',
      errorMessage: null,
      errorCode: null,
    },
  })

  const workerUrl = process.env.WORKER_URL ?? 'http://localhost:8000'
  fetch(`${workerUrl}/jobs/${id}/process`, { method: 'POST' }).catch(() => {})

  const updated = await db.job.findUnique({ where: { id } })
  return NextResponse.json(
    updated ? serializeExtraction(updated) : { job_id: id, status: 'queued_extract' },
    { status: 202 },
  )
}
