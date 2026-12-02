import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { deliverJobWebhooks, type WebhookEventName } from '@/backend/webhooks'
import { recordUsage } from '@/backend/usage'
import { setJobRetention } from '@/backend/ops'

function parseJson(raw: string | null) {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/** Worker → web: usage ledger + signed webhooks after status change. */
export async function POST(req: NextRequest) {
  const expected = process.env.INTERNAL_JOB_EVENT_SECRET || process.env.NEXTAUTH_SECRET
  const got = req.headers.get('x-internal-secret') || ''
  if (!expected || got !== expected) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Bad internal secret' } }, { status: 401 })
  }

  const body = await req.json().catch(() => ({}))
  const jobId = String(body.job_id || '')
  const event = String(body.event || '') as WebhookEventName
  if (!jobId || !event) {
    return NextResponse.json({ error: { code: 'VALIDATION', message: 'job_id and event required' } }, { status: 400 })
  }

  const job = await db.job.findUnique({ where: { id: jobId } })
  if (!job?.organizationId) {
    return NextResponse.json({ error: { code: 'JOB_NOT_FOUND', message: 'Job not found' } }, { status: 404 })
  }

  if (
    event === 'extraction.completed' ||
    event === 'extraction.failed' ||
    event === 'extraction.review_required'
  ) {
    const existing = await db.usageLedger.findFirst({ where: { jobId } })
    if (!existing && event !== 'extraction.failed') {
      // Bill only when we produced an extract (completed or needs review)
      await recordUsage({
        organizationId: job.organizationId,
        userId: job.userId,
        templateId: job.templateId,
        jobId: job.id,
        billablePages: job.billablePages ?? job.pageCount ?? 1,
        modelUsed: job.llmModelUsed,
        usedFallback: job.usedFallback,
        tierMixJson: JSON.stringify({
          model_used: job.llmModelUsed,
          used_fallback: job.usedFallback,
          tokens_in: job.llmTokensIn,
          tokens_out: job.llmTokensOut,
          channel: job.channel,
        }),
      })
    }
    if (
      (event === 'extraction.completed' || event === 'extraction.review_required') &&
      !job.retentionUntil
    ) {
      await setJobRetention(job.id, job.organizationId)
    }
  }

  const validation = parseJson(job.validationJson) as { warnings?: string[] } | null

  await deliverJobWebhooks({
    organizationId: job.organizationId,
    jobId: job.id,
    event,
    templateId: job.templateId,
    overrideUrl: job.webhookOverrideUrl,
    classification: parseJson(job.classificationJson),
    data: parseJson(job.extractedJson),
    confidence: parseJson(job.confidenceJson),
    warnings: validation?.warnings ?? [],
    error:
      event === 'extraction.failed'
        ? { code: job.errorCode, message: job.errorMessage }
        : undefined,
  })

  return NextResponse.json({ ok: true })
}
