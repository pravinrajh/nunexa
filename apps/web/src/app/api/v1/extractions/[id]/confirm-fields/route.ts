import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { serializeExtraction } from '@/backend/jobs-public'
import { triggerWorkerJob } from '@/backend/internal-auth'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'extract:write', {
    rateLimitPolicy: 'v1_extract_write',
  })
  if ('error' in result) return withRequestIdHeader(result.error, requestId)
  const { id } = await ctx.params

  try {
    const job = await db.job.findFirst({
      where: { id, organizationId: result.auth.organizationId },
    })
    if (!job) {
      return apiErrorResponse({
        code: 'JOB_NOT_FOUND',
        message: 'Job not found',
        status: 404,
        requestId,
      })
    }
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

    const detected = job.detectedFieldsJson ? JSON.parse(job.detectedFieldsJson) : []
    let selectedDefs = selected.map((name: string) => {
      const hit = Array.isArray(detected) ? detected.find((d: { name: string }) => d.name === name) : null
      return hit ?? { name, type: 'string', required: false, description: name }
    })

    if (job.templateId) {
      const tmpl = await db.template.findFirst({
        where: { id: job.templateId, organizationId: result.auth.organizationId },
      })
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
        customFieldAttemptsJson: JSON.stringify(
          custom.map((q: string) => ({ query: String(q), found: false })),
        ),
        status: 'queued_extract',
        stage: 'queued_extract',
        errorMessage: null,
        errorCode: null,
      },
    })

    triggerWorkerJob(id, requestId)

    const updated = await db.job.findUnique({ where: { id } })
    return withRequestIdHeader(
      NextResponse.json(
        updated ? serializeExtraction(updated) : { job_id: id, status: 'queued_extract' },
        { status: 202 },
      ),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/v1/extractions/[id]/confirm-fields',
      method: 'POST',
      organizationId: result.auth.organizationId,
      jobId: id,
      defaultMessage: 'Unable to confirm extraction fields',
    })
  }
}
