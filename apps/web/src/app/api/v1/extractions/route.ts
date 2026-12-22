import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { resolveEffectivePlanLimits } from '@/backend/entitlements'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { triggerWorkerJob } from '@/backend/internal-auth'
import { serializeExtraction } from '@/backend/jobs-public'
import { normalizeCaptureSource } from '@/backend/page-counter'
import {
  assertApiQuota,
  releaseQuotaReservation,
  reserveQuotaForJob,
  validateUploadAgainstPlanLimits,
} from '@/backend/quota'
import { SsrfBlockedError, validateWebhookUrl } from '@/backend/ssrf'
import { saveUpload } from '@/backend/storage'

const SAFE_IDEMPOTENCY_RE = /^[A-Za-z0-9._:-]{4,128}$/

function parsePreferWait(req: NextRequest): number {
  const prefer = req.headers.get('prefer') || ''
  const m = prefer.match(/wait\s*=\s*(\d+)/i)
  if (!m) return 0
  return Math.min(30, Math.max(0, parseInt(m[1], 10)))
}

async function waitForJob(jobId: string, organizationId: string, seconds: number) {
  const deadline = Date.now() + seconds * 1000
  const terminal = new Set(['completed', 'failed', 'canceled', 'awaiting_selection', 'review_required'])
  while (Date.now() < deadline) {
    const job = await db.job.findFirst({ where: { id: jobId, organizationId } })
    if (job && terminal.has(job.status)) return job
    await new Promise((r) => setTimeout(r, 750))
  }
  return db.job.findFirst({ where: { id: jobId, organizationId } })
}

export async function POST(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'extract:write', {
    rateLimitPolicy: 'v1_extract_write',
  })
  if ('error' in result) return withRequestIdHeader(result.error, requestId)
  const orgId = result.auth.organizationId
  const userId = result.auth.kind === 'session' ? result.auth.userId : null
  let createdJobId: string | null = null

  try {
    const form = await req.formData()
    const file = form.get('file')
    if (!file || !(file instanceof File)) {
      return apiErrorResponse({
        code: 'NO_FILE',
        message: 'No file uploaded',
        status: 400,
        requestId,
      })
    }

    const templateIdRaw = form.get('template_id')
    if (typeof templateIdRaw !== 'string' || !templateIdRaw.trim()) {
      return apiErrorResponse({
        code: 'VALIDATION',
        message: 'template_id is required for B2B API',
        status: 400,
        requestId,
      })
    }
    const tmpl = await db.template.findFirst({
      where: { id: templateIdRaw.trim(), organizationId: orgId },
    })
    if (!tmpl) {
      return apiErrorResponse({
        code: 'TEMPLATE_NOT_FOUND',
        message: 'Template not found',
        status: 404,
        requestId,
      })
    }
    if (!tmpl.isPublished) {
      return apiErrorResponse({
        code: 'TEMPLATE_NOT_PUBLISHED',
        message: 'Template must be published before use in extraction API',
        status: 409,
        requestId,
      })
    }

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
        return apiErrorResponse({
          code: 'VALIDATION',
          message: 'selected_fields must be JSON array',
          status: 400,
          requestId,
        })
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
    if (webhookOverride) {
      try {
        await validateWebhookUrl(webhookOverride)
      } catch (e) {
        const msg = e instanceof SsrfBlockedError ? e.message : 'Invalid webhook_url'
        return apiErrorResponse({
          code: 'VALIDATION',
          message: msg,
          status: 400,
          requestId,
        })
      }
    }

    // Optional Idempotency-Key deduplication for B2B API calls
    const rawIdemHeader = req.headers.get('idempotency-key')?.trim()
    const scopedIdemKey =
      rawIdemHeader && SAFE_IDEMPOTENCY_RE.test(rawIdemHeader)
        ? `req_idem:org:${orgId}:${rawIdemHeader}`
        : undefined

    if (scopedIdemKey) {
      const priorRes = await db.quotaReservation.findUnique({
        where: { idempotencyKey: scopedIdemKey },
      })
      if (priorRes) {
        const priorJob = await db.job.findFirst({
          where: { id: priorRes.jobId, organizationId: orgId },
        })
        if (priorJob) {
          return withRequestIdHeader(
            NextResponse.json(
              {
                job_id: priorJob.id,
                status: priorJob.status,
                status_url: `/api/v1/extractions/${priorJob.id}`,
                classification: null,
                idempotent_replay: true,
              },
              { status: 202 },
            ),
            requestId,
          )
        }
      }
    }

    await assertApiQuota(orgId)

    // Fast O(1) file-size pre-check before buffering full payload
    const preLimits = await resolveEffectivePlanLimits(db, { organizationId: orgId })
    if (file.size > preLimits.maxFileBytes) {
      const mb = Math.round((preLimits.maxFileBytes / (1024 * 1024)) * 10) / 10
      return apiErrorResponse({
        code: 'MAX_FILE_SIZE_EXCEEDED',
        message: `File exceeds maximum size of ${mb} MB for ${preLimits.planCode} plan.`,
        status: 413,
        requestId,
        extra: {
          max_file_bytes: preLimits.maxFileBytes,
          actual_file_bytes: file.size,
        },
      })
    }

    const rawCaptureSource = form.get('capture_source')
    const initialCaptureSource = normalizeCaptureSource(rawCaptureSource, 'b2b')

    const fileBuffer = Buffer.from(await file.arrayBuffer())
    const validated = await validateUploadAgainstPlanLimits({
      fileSize: file.size,
      claimedMime: file.type || 'application/octet-stream',
      fileBuffer,
      captureSource: initialCaptureSource,
      organizationId: orgId,
      isGuest: false,
    })
    const effectiveCaptureSource = normalizeCaptureSource(
      rawCaptureSource,
      'b2b',
      validated.mimeType,
    )

    const job = await db.job.create({
      data: {
        organizationId: orgId,
        userId,
        templateId: tmpl.id,
        channel: 'b2b',
        captureSource: effectiveCaptureSource,
        mode: 'selected_fields',
        fileName: file.name,
        fileSize: file.size,
        mimeType: validated.mimeType,
        pageCount: validated.pageCount,
        billablePages: validated.billablePages,
        storageKey: 'pending',
        status: 'uploading',
        stage: 'uploading',
        selectedFieldsJson: JSON.stringify(selectedDefs),
        webhookOverrideUrl: webhookOverride || null,
      },
    })
    createdJobId = job.id

    try {
      await reserveQuotaForJob({
        jobId: job.id,
        idempotencyKey: scopedIdemKey,
        organizationId: orgId,
        userId,
        templateId: tmpl.id,
        pageCount: validated.pageCount,
        billablePages: validated.billablePages,
        fileSize: file.size,
      })
    } catch (quotaErr) {
      await db.job.delete({ where: { id: job.id } }).catch(() => {})
      createdJobId = null
      throw quotaErr
    }

    let storageKey: string
    try {
      storageKey = await saveUpload(job.id, file.name, fileBuffer, {
        contentType: validated.mimeType,
        organizationId: orgId,
      })
    } catch (uploadErr) {
      await db.job
        .update({
          where: { id: job.id },
          data: {
            status: 'failed',
            stage: 'upload_failed',
            errorCode: 'STORAGE_UPLOAD_FAILED',
            errorMessage: 'Failed to persist uploaded document',
            completedAt: new Date(),
          },
        })
        .catch(() => {})
      await releaseQuotaReservation({
        jobId: job.id,
        reason: 'STORAGE_UPLOAD_FAILED',
      }).catch(() => {})
      throw uploadErr
    }

    await db.job.update({
      where: { id: job.id },
      data: { storageKey, status: 'queued', stage: 'queued' },
    })

    triggerWorkerJob(job.id, requestId)

    const waitSec = parsePreferWait(req)
    if (waitSec > 0) {
      const done = await waitForJob(job.id, orgId, waitSec)
      if (
        done &&
        ['completed', 'failed', 'canceled', 'awaiting_selection', 'review_required'].includes(done.status)
      ) {
        return withRequestIdHeader(
          NextResponse.json(serializeExtraction(done), { status: 200 }),
          requestId,
        )
      }
    }

    return withRequestIdHeader(
      NextResponse.json(
        {
          job_id: job.id,
          status: 'queued',
          status_url: `/api/v1/extractions/${job.id}`,
          classification: null,
          reserved_pages: validated.billablePages,
        },
        { status: 202 },
      ),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/v1/extractions',
      method: 'POST',
      organizationId: orgId,
      jobId: createdJobId,
      userId,
      defaultMessage: 'Extraction upload failed due to an internal error',
    })
  }
}

export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'extract:read')
  if ('error' in result) return withRequestIdHeader(result.error, requestId)

  try {
    const { parseCursorPagination, decodeCreatedAtCursor, nextCursorFromRows } = await import(
      '@/backend/pagination'
    )
    const { limit, cursor } = parseCursorPagination(req.nextUrl.searchParams, {
      defaultLimit: 50,
      maxLimit: 100,
    })
    const decoded = decodeCreatedAtCursor(cursor)
    const status = req.nextUrl.searchParams.get('status')
    const jobs = await db.job.findMany({
      where: {
        organizationId: result.auth.organizationId,
        channel: 'b2b',
        guestSessionId: null,
        ...(status ? { status } : {}),
        ...(decoded
          ? {
              OR: [
                { createdAt: { lt: decoded.createdAt } },
                { createdAt: decoded.createdAt, id: { lt: decoded.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
    })
    return withRequestIdHeader(
      NextResponse.json({
        extractions: jobs.map(serializeExtraction),
        next_cursor: nextCursorFromRows(jobs, limit),
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/v1/extractions',
      method: 'GET',
      organizationId: result.auth.organizationId,
      defaultMessage: 'Unable to fetch extractions',
    })
  }
}
