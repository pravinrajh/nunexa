import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth, jsonError } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { assertAllowedFile, saveUpload } from '@/backend/storage'
import { serializeExtraction } from '@/backend/jobs-public'
import { assertApiQuota } from '@/backend/quota'

function parsePreferWait(req: NextRequest): number {
  const prefer = req.headers.get('prefer') || ''
  const m = prefer.match(/wait\s*=\s*(\d+)/i)
  if (!m) return 0
  return Math.min(30, Math.max(0, parseInt(m[1], 10)))
}

async function waitForJob(jobId: string, organizationId: string, seconds: number) {
  const deadline = Date.now() + seconds * 1000
  const terminal = new Set(['completed', 'failed', 'awaiting_selection', 'review_required'])
  while (Date.now() < deadline) {
    const job = await db.job.findFirst({ where: { id: jobId, organizationId } })
    if (job && terminal.has(job.status)) return job
    await new Promise((r) => setTimeout(r, 750))
  }
  return db.job.findFirst({ where: { id: jobId, organizationId } })
}

export async function POST(req: NextRequest) {
  const result = await requireApiAuth(req, 'extract:write')
  if ('error' in result) return result.error
  const orgId = result.auth.organizationId
  const userId = result.auth.kind === 'session' ? result.auth.userId : null

  try {
    await assertApiQuota(orgId)

    const form = await req.formData()
    const file = form.get('file')
    if (!file || !(file instanceof File)) {
      return jsonError('NO_FILE', 'No file uploaded', 400)
    }

    const templateIdRaw = form.get('template_id')
    if (typeof templateIdRaw !== 'string' || !templateIdRaw.trim()) {
      return jsonError('VALIDATION', 'template_id is required for B2B API', 400)
    }
    const tmpl = await db.template.findFirst({
      where: { id: templateIdRaw.trim(), organizationId: orgId },
    })
    if (!tmpl) return jsonError('TEMPLATE_NOT_FOUND', 'Template not found', 404)

    let selectedDefs: unknown[] = []
    const selectedRaw = form.get('selected_fields')
    if (typeof selectedRaw === 'string' && selectedRaw.trim()) {
      try {
        const parsed = JSON.parse(selectedRaw)
        if (Array.isArray(parsed)) {
          if (parsed.every((x) => typeof x === 'string')) {
            const tfields = JSON.parse(tmpl.fieldsJson || '[]') as Array<{ name: string }>
            selectedDefs = parsed.map((name: string) => {
              const hit = Array.isArray(tfields) ? tfields.find((f) => f.name === name) : null
              return hit ?? { name, type: 'string', required: false }
            })
          } else {
            selectedDefs = parsed
          }
        }
      } catch {
        return jsonError('VALIDATION', 'selected_fields must be JSON array', 400)
      }
    } else {
      try {
        selectedDefs = JSON.parse(tmpl.fieldsJson || '[]')
      } catch {
        selectedDefs = []
      }
    }

    const webhookOverride =
      typeof form.get('webhook_url') === 'string' ? String(form.get('webhook_url')).trim() : ''

    const buffer = Buffer.from(await file.arrayBuffer())
    const mimeType = assertAllowedFile(file.type || 'application/octet-stream', file.size, buffer)

    const job = await db.job.create({
      data: {
        organizationId: orgId,
        userId,
        templateId: tmpl.id,
        channel: 'b2b',
        mode: 'selected_fields',
        fileName: file.name,
        fileSize: file.size,
        mimeType,
        storageKey: 'pending',
        status: 'queued',
        stage: 'queued',
        selectedFieldsJson: JSON.stringify(selectedDefs),
        webhookOverrideUrl: webhookOverride || null,
      },
    })

    const storageKey = await saveUpload(job.id, file.name, buffer)
    await db.job.update({ where: { id: job.id }, data: { storageKey } })

    const workerUrl = process.env.WORKER_URL ?? 'http://localhost:8000'
    fetch(`${workerUrl}/jobs/${job.id}/process`, { method: 'POST' }).catch(() => {})

    const waitSec = parsePreferWait(req)
    if (waitSec > 0) {
      const done = await waitForJob(job.id, orgId, waitSec)
      if (done && ['completed', 'failed', 'awaiting_selection', 'review_required'].includes(done.status)) {
        return NextResponse.json(serializeExtraction(done), {
          status: done.status === 'failed' ? 200 : 200,
        })
      }
    }

    return NextResponse.json(
      {
        job_id: job.id,
        status: 'queued',
        status_url: `/api/v1/extractions/${job.id}`,
        classification: null,
      },
      { status: 202 },
    )
  } catch (e) {
    const err = e as Error & { code?: string; checkout?: boolean }
    const code = err.code ?? 'INTERNAL'
    const status =
      code === 'FILE_TOO_LARGE'
        ? 413
        : code === 'UNSUPPORTED_TYPE'
          ? 400
          : code === 'QUOTA_EXCEEDED'
            ? 402
            : 500
    return NextResponse.json(
      { error: { code, message: err.message ?? 'Upload failed', checkout: Boolean(err.checkout) } },
      { status },
    )
  }
}

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, 'extract:read')
  if ('error' in result) return result.error

  const jobs = await db.job.findMany({
    where: { organizationId: result.auth.organizationId, channel: 'b2b' },
    orderBy: { createdAt: 'desc' },
    take: 50,
  })
  return NextResponse.json({ extractions: jobs.map(serializeExtraction) })
}
