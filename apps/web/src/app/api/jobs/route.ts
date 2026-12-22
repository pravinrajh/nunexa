import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { resolveEffectivePlanLimits } from '@/backend/entitlements'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { triggerWorkerJob } from '@/backend/internal-auth'
import { normalizeCaptureSource } from '@/backend/page-counter'
import {
  assertAuthQuota,
  assertGuestQuota,
  getOrgQuotaSnapshot,
  getOrCreateGuestSession,
  releaseQuotaReservation,
  reserveQuotaForJob,
  validateUploadAgainstPlanLimits,
} from '@/backend/quota'
import { buildIpDimension, enforceRateLimit } from '@/backend/rate-limit'
import { findContentDuplicate, sha256Buffer } from '@/backend/duplicates'
import { requireSession } from '@/backend/session'
import { saveUpload } from '@/backend/storage'

const SAFE_IDEMPOTENCY_RE = /^[A-Za-z0-9._:-]{4,128}$/

export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const session = await requireSession()
  if (!session) {
    return apiErrorResponse({
      code: 'UNAUTHORIZED',
      message: 'Sign in required',
      status: 401,
      requestId,
    })
  }

  try {
    const statusParam = (req.nextUrl.searchParams.get('status') || '').trim()
    const reviewParam = (req.nextUrl.searchParams.get('review') || '').trim().toLowerCase()
    const takeRaw = Number(req.nextUrl.searchParams.get('limit') || 50)
    const take = Number.isFinite(takeRaw) ? Math.min(100, Math.max(1, Math.floor(takeRaw))) : 50
    const includeStats = req.nextUrl.searchParams.get('stats') === '1'

    const where: {
      organizationId: string
      guestSessionId: null
      status?: string | { in: string[] }
    } = {
      organizationId: session.user.organizationId!,
      guestSessionId: null,
    }
    if (statusParam) {
      if (statusParam === 'failed') {
        where.status = { in: ['failed', 'canceled', 'cancelled'] }
      } else if (statusParam === 'active') {
        where.status = {
          in: ['uploading', 'queued', 'processing', 'classifying', 'parsing', 'queued_extract', 'extracting'],
        }
      } else {
        where.status = statusParam
      }
    } else if (reviewParam === '1' || reviewParam === 'pending') {
      where.status = { in: ['awaiting_selection', 'completed', 'failed'] }
    }

    const jobs = await db.job.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take,
      select: {
        id: true,
        fileName: true,
        status: true,
        stage: true,
        pageCount: true,
        billablePages: true,
        createdAt: true,
        completedAt: true,
        errorCode: true,
        errorMessage: true,
        llmModelUsed: true,
        originalDeletedAt: true,
        retentionUntil: true,
        confidenceJson: true,
        classificationJson: true,
      },
    })

    const mapped = jobs.map((j) => {
      let needsReview = j.status === 'awaiting_selection' || j.status === 'failed'
      let lowConfidenceFields = 0
      let validationIssues = 0
      if (j.confidenceJson) {
        try {
          const conf = JSON.parse(j.confidenceJson) as Record<string, unknown>
          for (const [k, v] of Object.entries(conf)) {
            if (k.startsWith('_')) continue
            if (typeof v === 'number' && v < 0.7) {
              lowConfidenceFields += 1
              needsReview = true
            }
          }
          const validation = conf._validation
          if (Array.isArray(validation)) validationIssues = validation.length
          else if (validation && typeof validation === 'object') {
            const issues = (validation as { issues?: unknown }).issues
            if (Array.isArray(issues)) validationIssues = issues.length
          }
          if (validationIssues > 0) needsReview = true
        } catch {
          /* ignore bad json */
        }
      }
      let docType: string | null = null
      if (j.classificationJson) {
        try {
          const c = JSON.parse(j.classificationJson) as { doc_type?: string }
          docType = c.doc_type ?? null
        } catch {
          /* ignore */
        }
      }
      return {
        id: j.id,
        fileName: j.fileName,
        status: j.status,
        stage: j.stage,
        pageCount: j.pageCount,
        billablePages: j.billablePages,
        createdAt: j.createdAt,
        completedAt: j.completedAt,
        errorCode: j.errorCode,
        errorMessage: j.errorMessage,
        llmModelUsed: j.llmModelUsed,
        originalDeletedAt: j.originalDeletedAt,
        retentionUntil: j.retentionUntil,
        doc_type: docType,
        needs_review: needsReview,
        low_confidence_fields: lowConfidenceFields,
        validation_issues: validationIssues,
      }
    })

    const filtered =
      reviewParam === '1' || reviewParam === 'pending'
        ? mapped.filter((j) => j.needs_review || j.status === 'awaiting_selection')
        : mapped

    const quota = await getOrgQuotaSnapshot(session.user.organizationId, session.user.id)
    const payload: Record<string, unknown> = {
      jobs: filtered,
      quota: {
        free_used: quota.free_used ?? 0,
        free_reserved: quota.free_reserved ?? 0,
        free_limit: quota.free_limit ?? 7,
        plan_code: quota.plan_code,
        mode: quota.mode,
        pages_remaining: quota.pages_remaining,
        subscription_pages_remaining: quota.subscription_pages_remaining,
        pack_pages_remaining: quota.pack_pages_remaining,
        reserved_pages: quota.reserved_pages,
        subscription_status: quota.subscription_status,
        checkout_required: quota.checkout_required,
      },
    }
    if (includeStats && session.user.organizationId) {
      const { getOrgJobStats } = await import('@/backend/job-stats')
      payload.stats = await getOrgJobStats(session.user.organizationId)
    }
    return withRequestIdHeader(NextResponse.json(payload), requestId)
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/jobs',
      method: 'GET',
      organizationId: session.user.organizationId,
      userId: session.user.id,
      defaultMessage: 'Unable to fetch jobs',
    })
  }
}

export async function POST(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const session = await requireSession()

  let organizationId: string | undefined = session?.user?.organizationId
  const userId = session?.user?.id
  let guestSessionId: string | undefined
  let createdJobId: string | null = null

  try {
    if (session?.user?.id) {
      const rl = await enforceRateLimit({
        policy: 'auth_job_create',
        dimensions: [
          { scope: 'user', value: session.user.id },
          ...(session.user.organizationId
            ? [{ scope: 'org' as const, value: session.user.organizationId }]
            : []),
        ],
      })
      if (!rl.ok) return withRequestIdHeader(rl.response, requestId)
    } else {
      const ipRl = await enforceRateLimit({
        policy: 'guest_upload',
        dimensions: [buildIpDimension(req.headers)],
      })
      if (!ipRl.ok) return withRequestIdHeader(ipRl.response, requestId)

      const guest = await getOrCreateGuestSession()
      const guestRl = await enforceRateLimit({
        policy: 'guest_upload',
        dimensions: [{ scope: 'guest', value: guest.id }],
      })
      if (!guestRl.ok) return withRequestIdHeader(guestRl.response, requestId)

      guestSessionId = guest.id
      organizationId = undefined
    }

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
    let templateId: string | null = null
    if (typeof templateIdRaw === 'string' && templateIdRaw.trim()) {
      if (!session?.user?.organizationId) {
        return apiErrorResponse({
          code: 'UNAUTHORIZED',
          message: 'Sign in required to use templates',
          status: 401,
          requestId,
        })
      }
      const tmpl = await db.template.findFirst({
        where: {
          id: templateIdRaw.trim(),
          organizationId: session.user.organizationId,
        },
      })
      if (!tmpl) {
        return apiErrorResponse({
          code: 'TEMPLATE_NOT_FOUND',
          message: 'Template not found for this org',
          status: 404,
          requestId,
        })
      }
      if (!tmpl.isPublished && session.user.role !== 'admin') {
        return apiErrorResponse({
          code: 'TEMPLATE_NOT_PUBLISHED',
          message: 'Template must be published',
          status: 409,
          requestId,
        })
      }
      templateId = tmpl.id
    }

    // Optional request-level Idempotency-Key deduplication
    const rawIdemHeader = req.headers.get('idempotency-key')?.trim()
    const ownerScope = organizationId ? `org:${organizationId}` : `guest:${guestSessionId}`
    const scopedIdemKey =
      rawIdemHeader && SAFE_IDEMPOTENCY_RE.test(rawIdemHeader)
        ? `req_idem:${ownerScope}:${rawIdemHeader}`
        : undefined

    if (scopedIdemKey) {
      const priorRes = await db.quotaReservation.findUnique({
        where: { idempotencyKey: scopedIdemKey },
      })
      if (priorRes) {
        const priorJob = await db.job.findUnique({ where: { id: priorRes.jobId } })
        if (priorJob) {
          return withRequestIdHeader(
            NextResponse.json(
              {
                job_id: priorJob.id,
                status: priorJob.status,
                status_url: `/api/jobs/${priorJob.id}`,
                idempotent_replay: true,
              },
              { status: 202 },
            ),
            requestId,
          )
        }
      }
    }

    // Check high-level quota eligibility before buffering large uploads when completely out of credits
    if (userId) {
      await assertAuthQuota(userId, organizationId)
    } else {
      await assertGuestQuota()
    }

    // Fast O(1) file-size pre-check BEFORE reading full file bytes into memory
    const isGuest = !userId
    const preLimits = await resolveEffectivePlanLimits(db, {
      organizationId,
      isGuest,
    })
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

    const channel = templateId ? 'b2b' : 'b2c'
    const rawCaptureSource = form.get('capture_source')
    const initialCaptureSource = normalizeCaptureSource(rawCaptureSource, channel)

    // Note: Any client-supplied `page_count` or `billable_pages` in formData is intentionally ignored.
    const fileBuffer = Buffer.from(await file.arrayBuffer())
    const contentSha256 = sha256Buffer(fileBuffer)
    let contentDuplicate: Awaited<ReturnType<typeof findContentDuplicate>> = null
    if (organizationId) {
      contentDuplicate = await findContentDuplicate({
        organizationId,
        contentSha256,
      })
    }
    const validated = await validateUploadAgainstPlanLimits({
      fileSize: file.size,
      claimedMime: file.type || 'application/octet-stream',
      fileBuffer,
      captureSource: initialCaptureSource,
      organizationId,
      isGuest,
    })
    const effectiveCaptureSource = normalizeCaptureSource(
      rawCaptureSource,
      channel,
      validated.mimeType,
    )

    const job = await db.job.create({
      data: {
        organizationId: organizationId ?? null,
        userId: userId ?? null,
        guestSessionId: guestSessionId ?? null,
        templateId,
        channel,
        captureSource: effectiveCaptureSource,
        mode: 'selected_fields',
        fileName: file.name,
        fileSize: file.size,
        mimeType: validated.mimeType,
        pageCount: validated.pageCount,
        billablePages: validated.billablePages,
        contentSha256,
        storageKey: 'pending',
        status: 'uploading',
        stage: 'uploading',
      },
    })
    createdJobId = job.id

    // Atomically reserve quota for this job; if insufficient (e.g. concurrent race), delete unqueued pending shell
    try {
      await reserveQuotaForJob({
        jobId: job.id,
        idempotencyKey: scopedIdemKey,
        organizationId: organizationId ?? null,
        userId: userId ?? null,
        guestSessionId: guestSessionId ?? null,
        templateId,
        pageCount: validated.pageCount,
        billablePages: validated.billablePages,
        fileSize: file.size,
      })
    } catch (quotaErr) {
      await db.job.delete({ where: { id: job.id } }).catch(() => {})
      createdJobId = null
      throw quotaErr
    }

    // Persist file to cloud/local storage; if storage fails, mark job failed AND release the reservation!
    let storageKey: string
    try {
      storageKey = await saveUpload(job.id, file.name, fileBuffer, {
        contentType: validated.mimeType,
        organizationId: userId ? organizationId : null,
        guestSessionId: guestSessionId ?? null,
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

    return withRequestIdHeader(
      NextResponse.json(
        {
          job_id: job.id,
          status: 'queued',
          status_url: `/api/jobs/${job.id}`,
          reserved_pages: validated.billablePages,
          content_sha256: contentSha256,
          ...(contentDuplicate
            ? {
                duplicate_warning: {
                  kind: 'content_sha256',
                  prior_job_id: contentDuplicate.id,
                  prior_file_name: contentDuplicate.fileName,
                  prior_status: contentDuplicate.status,
                  prior_created_at: contentDuplicate.createdAt,
                  message:
                    'This file matches a previous upload byte-for-byte. Processing continues; review before paying or exporting.',
                },
              }
            : {}),
        },
        { status: 202 },
      ),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/jobs',
      method: 'POST',
      organizationId: organizationId ?? null,
      jobId: createdJobId,
      userId: userId ?? null,
      defaultMessage: 'Upload failed due to an internal error',
    })
  }
}
