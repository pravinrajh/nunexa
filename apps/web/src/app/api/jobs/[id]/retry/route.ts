import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { triggerWorkerJob } from '@/backend/internal-auth'
import { requireAuthorizedJob } from '@/backend/job-access'
import { assertCapability } from '@/backend/rbac'

const MAX_RETRIES = 3

/**
 * Safe retry / re-extract:
 * - failed parse → re-queue full pipeline (if original still on disk)
 * - failed extract / completed / review_required → re-queue extract with same or new fields
 * Never bumps freemium quota again (same job).
 */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { id } = await ctx.params
  // Strictly scoped to the caller's org or guest session (never an unscoped lookup).
  const access = await requireAuthorizedJob(id)
  if ('error' in access) return access.error
  const { job, actor } = access

  if (actor.kind === 'org') {
    const cap = assertCapability(actor.role, 'jobs.write')
    if (!cap.ok) {
      return NextResponse.json({ error: { code: cap.code, message: cap.message } }, { status: 403 })
    }
  }

  if ((job.retryCount ?? 0) >= MAX_RETRIES) {
    return NextResponse.json(
      { error: { code: 'RETRY_LIMIT', message: `Max ${MAX_RETRIES} retries for this job` } },
      { status: 429 },
    )
  }

  const body = await req.json().catch(() => ({}))
  const selected = Array.isArray(body.selected_fields) ? body.selected_fields : null
  const custom = Array.isArray(body.custom_fields) ? body.custom_fields : null

  const originalGone = Boolean(job.originalDeletedAt)
  const hasPreview = Boolean(job.previewMarkdown)
  const canReparse = !originalGone
  const canReextract = hasPreview

  const failedEarly =
    job.status === 'failed' &&
    (!job.stage || job.stage === 'failed' || job.stage === 'stuck_sweeper' || job.stage === 'classifying' || job.stage === 'parsing')

  let nextStatus: 'queued' | 'queued_extract'
  let data: Record<string, unknown> = {
    retryCount: { increment: 1 },
    errorMessage: null,
    errorCode: null,
    completedAt: null,
  }

  if (failedEarly || (job.status === 'failed' && !hasPreview)) {
    if (!canReparse) {
      return NextResponse.json(
        {
          error: {
            code: 'ORIGINAL_GONE',
            message: 'Original file was purged. Upload again to retry.',
          },
        },
        { status: 409 },
      )
    }
    nextStatus = 'queued'
    data = {
      ...data,
      status: 'queued',
      stage: 'queued',
      extractedJson: null,
      confidenceJson: null,
      validationJson: null,
    }
  } else if (
    ['failed', 'completed', 'review_required', 'awaiting_selection'].includes(job.status) ||
    job.stage === 'extract_failed'
  ) {
    if (!canReextract) {
      return NextResponse.json(
        {
          error: {
            code: 'NO_PREVIEW',
            message: 'No parsed preview to re-extract from. Upload again.',
          },
        },
        { status: 409 },
      )
    }

    const detected = job.detectedFieldsJson ? JSON.parse(job.detectedFieldsJson) : []
    let selectedDefs = job.selectedFieldsJson ? JSON.parse(job.selectedFieldsJson) : []

    if (selected && selected.length > 0) {
      selectedDefs = selected.map((name: string) => {
        const hit = Array.isArray(detected)
          ? detected.find((d: { name: string }) => d.name === name)
          : null
        return hit ?? { name, type: 'string', required: false, description: name }
      })
      data.selectedFieldsJson = JSON.stringify(selectedDefs)
    }

    if (custom) {
      data.customFieldAttemptsJson = JSON.stringify(
        custom.map((q: string) => ({ query: String(q), found: false })),
      )
    }

    if ((!selectedDefs || selectedDefs.length === 0) && (!custom || custom.length === 0)) {
      // Fall back to awaiting selection rather than failing
      nextStatus = 'queued_extract'
      if (!job.selectedFieldsJson) {
        await db.job.update({
          where: { id },
          data: {
            retryCount: { increment: 1 },
            status: 'awaiting_selection',
            stage: 'awaiting_selection',
            errorMessage: null,
            errorCode: null,
            completedAt: null,
          },
        })
        return NextResponse.json({ job_id: id, status: 'awaiting_selection', mode: 'pick_fields' })
      }
    }

    nextStatus = 'queued_extract'
    data = {
      ...data,
      status: 'queued_extract',
      stage: 'queued_extract',
    }
  } else {
    return NextResponse.json(
      {
        error: {
          code: 'INVALID_STATE',
          message: `Cannot retry job in status ${job.status}`,
        },
      },
      { status: 409 },
    )
  }

  await db.job.update({ where: { id }, data })

  triggerWorkerJob(id)

  return NextResponse.json({ job_id: id, status: nextStatus, retry_count: (job.retryCount ?? 0) + 1 }, { status: 202 })
}
