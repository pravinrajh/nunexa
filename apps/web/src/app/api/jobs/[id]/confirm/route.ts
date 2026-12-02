import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { requireAuthorizedJob } from '@/backend/job-access'
import { triggerWorkerJob } from '@/backend/internal-auth'
import { buildIpDimension, enforceRateLimit } from '@/backend/rate-limit'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'

function safeJsonArray(raw: string | null): unknown[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const requestId = getOrCreateRequestId(req)
  const { id } = await ctx.params
  const access = await requireAuthorizedJob(id)
  if ('error' in access) return withRequestIdHeader(access.error, requestId)
  const { job, actor } = access
  const organizationId = actor.kind === 'org' ? actor.organizationId : job.organizationId

  try {
    const rl = await enforceRateLimit({
      policy: 'job_confirm',
      dimensions:
        actor.kind === 'org'
          ? [
              { scope: 'user', value: actor.userId },
              { scope: 'org', value: actor.organizationId },
            ]
          : [
              buildIpDimension(req.headers),
              { scope: 'guest', value: actor.guestSessionId },
            ],
    })
    if (!rl.ok) return withRequestIdHeader(rl.response, requestId)

    if (job.status !== 'awaiting_selection') {
      return apiErrorResponse({
        code: 'INVALID_STATE',
        message: `Job is ${job.status}, expected awaiting_selection`,
        status: 409,
        requestId,
      })
    }

    const body = await req.json().catch(() => ({}))
    const selected = Array.isArray(body.selected_fields) ? body.selected_fields : []
    const custom = Array.isArray(body.custom_fields) ? body.custom_fields : []

    if (selected.length === 0 && custom.length === 0) {
      return apiErrorResponse({
        code: 'NO_FIELDS',
        message: 'Select at least one field',
        status: 400,
        requestId,
      })
    }

    let templateId = actor.kind === 'org' ? job.templateId : null
    if (
      actor.kind === 'org' &&
      typeof body.template_id === 'string' &&
      body.template_id.trim()
    ) {
      const tmpl = await db.template.findFirst({
        where: { id: body.template_id.trim(), organizationId: actor.organizationId },
      })
      if (!tmpl) {
        return apiErrorResponse({
          code: 'TEMPLATE_NOT_FOUND',
          message: 'Template not found for this org',
          status: 404,
          requestId,
        })
      }
      if (!tmpl.isPublished && actor.role !== 'admin') {
        return apiErrorResponse({
          code: 'TEMPLATE_NOT_PUBLISHED',
          message: 'Template must be published',
          status: 409,
          requestId,
        })
      }
      templateId = tmpl.id
    }

    const detected = safeJsonArray(job.detectedFieldsJson) as Array<{ name: string }>
    let selectedDefs = selected.map((name: string) => {
      const hit = detected.find((d) => d.name === name)
      return hit ?? { name, type: 'string', required: false, description: name }
    })

    if (actor.kind === 'org' && templateId && selected.length > 0) {
      const tmpl = await db.template.findFirst({
        where: { id: templateId, organizationId: actor.organizationId },
      })
      if (tmpl?.fieldsJson) {
        const tfields = safeJsonArray(tmpl.fieldsJson) as Array<{
          name: string
          type?: string
          required?: boolean
          description?: string
        }>
        selectedDefs = selected.map((name: string) => {
          const fromT = tfields.find((f) => f.name === name)
          const fromD = detected.find((d) => d.name === name)
          return fromT ?? fromD ?? { name, type: 'string', required: false, description: name }
        })
      }
    }

    const customAttempts = custom.map((q: string) => ({ query: String(q), found: false }))

    await db.job.update({
      where: { id: job.id },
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

    triggerWorkerJob(job.id, requestId)

    return withRequestIdHeader(
      NextResponse.json({ job_id: job.id, status: 'queued_extract' }, { status: 202 }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/jobs/[id]/confirm',
      method: 'POST',
      organizationId,
      jobId: job.id,
      defaultMessage: 'Unable to confirm extraction fields',
    })
  }
}
