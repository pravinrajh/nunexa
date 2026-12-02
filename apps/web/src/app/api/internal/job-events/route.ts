import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { requireInternalAuth } from '@/backend/internal-auth'
import { setJobRetention } from '@/backend/ops'
import {
  commitQuotaReservation,
  reconcileParsedJobQuota,
  releaseQuotaReservation,
} from '@/backend/quota'
import { deleteStorageObjectWithFallback } from '@/backend/storage'
import { deliverJobWebhooks, type WebhookEventName } from '@/backend/webhooks'
import { syncWorkflowWithJob } from '@/backend/workflows'
import { estimateJobCostPaise, buildProcessingMetrics } from '@/backend/ai-cost'

function parseJson(raw: string | null) {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

type InternalJobEventName = WebhookEventName | 'extraction.parsed'

/** Worker -> web: atomic reservation adjustment/commit/release + UsageLedger + signed webhooks. */
export async function POST(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const authError = requireInternalAuth(req)
  if (authError) return withRequestIdHeader(authError, requestId)

  let parsedJobId: string | null = null
  try {
    const body = await req.json().catch(() => ({}))
    const jobId = String(body.job_id || '')
    const event = String(body.event || '') as InternalJobEventName
    parsedJobId = jobId || null

    if (!jobId || !event) {
      return apiErrorResponse({
        code: 'VALIDATION',
        message: 'job_id and event required',
        status: 400,
        requestId,
      })
    }

    const job = await db.job.findUnique({ where: { id: jobId } })
    if (!job) {
      return apiErrorResponse({
        code: 'JOB_NOT_FOUND',
        message: 'Job not found',
        status: 404,
        requestId,
      })
    }

    // Prefer authoritative page counts from the worker payload when present; fall back to the job row.
    const payloadPageCount = Number(body.page_count)
    const payloadBillablePages = Number(body.billable_pages)
    const hasPayloadPages = Number.isFinite(payloadPageCount) && payloadPageCount > 0
    const hasPayloadBillable = Number.isFinite(payloadBillablePages) && payloadBillablePages > 0
    if (hasPayloadPages || hasPayloadBillable) {
      await db.job.update({
        where: { id: job.id },
        data: {
          ...(hasPayloadPages ? { pageCount: Math.floor(payloadPageCount) } : {}),
          ...(hasPayloadBillable
            ? { billablePages: Math.floor(payloadBillablePages) }
            : hasPayloadPages
              ? { billablePages: Math.floor(payloadPageCount) }
              : {}),
        },
      })
    }
    const actualPageCount = hasPayloadPages
      ? Math.floor(payloadPageCount)
      : (job.pageCount ?? 1)
    const actualBillablePages = hasPayloadBillable
      ? Math.floor(payloadBillablePages)
      : hasPayloadPages
        ? Math.floor(payloadPageCount)
        : (job.billablePages ?? job.pageCount ?? 1)

    const isGuestJob = Boolean(job.guestSessionId && !job.userId) || !job.organizationId

    // `extraction.review_required` has two meanings:
    //  - parse stage: document parsed, awaiting field selection (job.status = awaiting_selection)
    //  - post-extract: extract produced but validation needs human review (job.status = review_required)
    // The latter is billable like a completed extract and carries data + validation warnings.
    const isPostExtractReview =
      event === 'extraction.review_required' && job.status === 'review_required'
    const isCompletionEvent = event === 'extraction.completed' || isPostExtractReview
    const validation = parseJson(job.validationJson) as { warnings?: string[] } | null

    // 1) Parse-stage verification & quota adjustment (`extraction.parsed` or `extraction.review_required`)
    if (event === 'extraction.parsed' || (event === 'extraction.review_required' && !isPostExtractReview)) {
      try {
        await reconcileParsedJobQuota({
          jobId: job.id,
          actualPageCount,
          actualBillablePages,
        })
      } catch (limitErr) {
        const typed = limitErr as Error & { code?: string }
        const errCode = typed.code || 'PLAN_LIMIT_EXCEEDED'
        await db.job.update({
          where: { id: job.id },
          data: {
            status: 'failed',
            stage: 'failed',
            errorCode: errCode,
            errorMessage: typed.message,
            completedAt: new Date(),
          },
        })
        if (job.storageKey && job.storageKey !== 'pending' && !job.originalDeletedAt) {
          await deleteStorageObjectWithFallback(job.storageKey).catch(() => false)
          await db.job
            .update({ where: { id: job.id }, data: { originalDeletedAt: new Date() } })
            .catch(() => {})
        }
        if (!isGuestJob && job.organizationId) {
          await deliverJobWebhooks({
            organizationId: job.organizationId,
            jobId: job.id,
            event: 'extraction.failed',
            templateId: job.templateId,
            overrideUrl: job.webhookOverrideUrl,
            classification: parseJson(job.classificationJson),
            data: null,
            confidence: null,
            error: { code: errCode, message: typed.message },
          })
        }
        return withRequestIdHeader(
          NextResponse.json({ ok: true, aborted: true, error_code: errCode }),
          requestId,
        )
      }

      if (isGuestJob) {
        return withRequestIdHeader(NextResponse.json({ ok: true, guest: true }), requestId)
      }

      if (event === 'extraction.review_required') {
        await deliverJobWebhooks({
          organizationId: job.organizationId!,
          jobId: job.id,
          event: 'extraction.review_required',
          templateId: job.templateId,
          overrideUrl: job.webhookOverrideUrl,
          classification: parseJson(job.classificationJson),
          data: null,
          confidence: null,
        })
      }
      return withRequestIdHeader(NextResponse.json({ ok: true }), requestId)
    }

    // 2) Successful completion: reconcile parsed pages if needed & commit reservation
    if (isCompletionEvent) {
      await reconcileParsedJobQuota({
        jobId: job.id,
        actualPageCount,
        actualBillablePages,
      })

      const billablePages = job.billablePages ?? job.pageCount ?? 1
      await commitQuotaReservation({
        jobId: job.id,
        billablePages,
        modelUsed: job.llmModelUsed,
        usedFallback: job.usedFallback,
        templateId: job.templateId,
        tierMixJson: JSON.stringify({
          model_used: job.llmModelUsed,
          used_fallback: job.usedFallback,
          tokens_in: job.llmTokensIn,
          tokens_out: job.llmTokensOut,
          channel: job.channel,
          capture_source: job.captureSource,
        }),
      })

      if (!job.retentionUntil) {
        await setJobRetention(job.id, isGuestJob ? null : job.organizationId)
      }

      const metrics = buildProcessingMetrics({
        modelUsed: job.llmModelUsed,
        tokensIn: job.llmTokensIn,
        tokensOut: job.llmTokensOut,
        billablePages: job.billablePages ?? job.pageCount,
        usedFallback: job.usedFallback,
        totalProcessingMs: job.totalProcessingMs,
        ocrEngine: job.ocrEngine,
        attemptCount: job.attemptCount,
      })
      await db.job.update({
        where: { id: job.id },
        data: {
          estimatedCostPaise: estimateJobCostPaise({
            modelUsed: job.llmModelUsed,
            tokensIn: job.llmTokensIn,
            tokensOut: job.llmTokensOut,
            billablePages: job.billablePages ?? job.pageCount,
            usedFallback: job.usedFallback,
          }),
          processingMetricsJson: JSON.stringify(metrics),
        },
      })

      if (isGuestJob) {
        return withRequestIdHeader(NextResponse.json({ ok: true, guest: true }), requestId)
      }

      await deliverJobWebhooks({
        organizationId: job.organizationId!,
        jobId: job.id,
        event: isPostExtractReview ? 'extraction.review_required' : 'extraction.completed',
        templateId: job.templateId,
        overrideUrl: job.webhookOverrideUrl,
        classification: parseJson(job.classificationJson),
        data: parseJson(job.extractedJson),
        confidence: parseJson(job.confidenceJson),
        warnings: validation?.warnings ?? [],
      })

      const linkedRuns = await db.workflowRun.findMany({
        where: { jobId: job.id, organizationId: job.organizationId! },
        select: { id: true },
      })
      for (const wr of linkedRuns) {
        await syncWorkflowWithJob(wr.id).catch(() => null)
      }

      return withRequestIdHeader(NextResponse.json({ ok: true }), requestId)
    }

    // 3) Terminal failure: release reservation (NEVER charge customers for failed extractions!)
    if (event === 'extraction.failed') {
      await releaseQuotaReservation({
        jobId: job.id,
        reason: job.errorCode || 'EXTRACTION_FAILED',
      })

      if (isGuestJob) {
        return withRequestIdHeader(
          NextResponse.json({ ok: true, guest: true, quota_released: true }),
          requestId,
        )
      }

      await deliverJobWebhooks({
        organizationId: job.organizationId!,
        jobId: job.id,
        event: 'extraction.failed',
        templateId: job.templateId,
        overrideUrl: job.webhookOverrideUrl,
        classification: parseJson(job.classificationJson),
        data: null,
        confidence: null,
        error: { code: job.errorCode, message: job.errorMessage },
      })

      const linkedFailed = await db.workflowRun.findMany({
        where: { jobId: job.id, organizationId: job.organizationId! },
        select: { id: true },
      })
      for (const wr of linkedFailed) {
        await syncWorkflowWithJob(wr.id).catch(() => null)
      }

      return withRequestIdHeader(NextResponse.json({ ok: true, quota_released: true }), requestId)
    }

    return withRequestIdHeader(NextResponse.json({ ok: true, ignored: true }), requestId)
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/internal/job-events',
      method: 'POST',
      jobId: parsedJobId,
      defaultMessage: 'Unable to process job event',
    })
  }
}
