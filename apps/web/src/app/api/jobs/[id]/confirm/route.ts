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

  const detected = job.detectedFieldsJson ? JSON.parse(job.detectedFieldsJson) : []
  const selectedDefs = selected.map((name: string) => {
    const hit = Array.isArray(detected) ? detected.find((d: { name: string }) => d.name === name) : null
    return hit ?? { name, type: 'string', required: false, description: name }
  })

  const customAttempts = custom.map((q: string) => ({ query: String(q), found: false }))

  await db.job.update({
    where: { id },
    data: {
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
