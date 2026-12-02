import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { requireAuthorizedJob } from '@/backend/job-access'
import { releaseQuotaReservation } from '@/backend/quota'
import { deleteStorageObjectWithFallback } from '@/backend/storage'

const CANCELABLE_STATUSES = new Set(['queued', 'awaiting_selection', 'queued_extract'])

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
    if (job.status === 'canceled') {
      return withRequestIdHeader(
        NextResponse.json({ job_id: job.id, status: 'canceled', already_canceled: true }),
        requestId,
      )
    }

    if (!CANCELABLE_STATUSES.has(job.status)) {
      return apiErrorResponse({
        code: 'INVALID_STATE',
        message: `Job in status "${job.status}" cannot be canceled`,
        status: 409,
        requestId,
      })
    }

    const updated = await db.job.updateMany({
      where: {
        id: job.id,
        status: { in: [...CANCELABLE_STATUSES] },
      },
      data: {
        status: 'canceled',
        stage: 'canceled',
        errorCode: 'USER_CANCELED',
        errorMessage: 'Canceled by caller',
        completedAt: new Date(),
      },
    })

    if (updated.count !== 1) {
      return apiErrorResponse({
        code: 'INVALID_STATE',
        message: 'Job already transitioned and can no longer be canceled',
        status: 409,
        requestId,
      })
    }

    await releaseQuotaReservation({
      jobId: job.id,
      reason: 'USER_CANCELED',
    })

    if (job.storageKey && job.storageKey !== 'pending' && !job.originalDeletedAt) {
      await deleteStorageObjectWithFallback(job.storageKey).catch(() => false)
      await db.job
        .update({
          where: { id: job.id },
          data: { originalDeletedAt: new Date() },
        })
        .catch(() => {})
    }

    if (organizationId) {
      await db.auditLog.create({
        data: {
          organizationId,
          actorId: actor.kind === 'org' ? actor.userId : null,
          actorType: actor.kind === 'org' ? 'user' : 'guest',
          action: 'job.canceled',
          resourceType: 'job',
          resourceId: job.id,
          metadataJson: JSON.stringify({ previousStatus: job.status }),
        },
      })
    }

    return withRequestIdHeader(
      NextResponse.json({ job_id: job.id, status: 'canceled', quota_released: true }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/jobs/[id]/cancel',
      method: 'POST',
      organizationId,
      jobId: job.id,
      defaultMessage: 'Unable to cancel job',
    })
  }
}
