import { NextRequest, NextResponse } from 'next/server'
import { requireAuthorizedJob } from '@/backend/job-access'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { assertCapability } from '@/backend/rbac'
import { softDeleteJobContent } from '@/backend/retention'

/** Soft-delete document content + extracted payload (keeps job shell / billing records). */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const requestId = getOrCreateRequestId(req)
  const { id } = await ctx.params
  const access = await requireAuthorizedJob(id)
  if ('error' in access) return withRequestIdHeader(access.error, requestId)

  if (access.actor.kind !== 'org') {
    return apiErrorResponse({
      code: 'FORBIDDEN',
      message: 'Guest sessions cannot permanently forget documents via this endpoint',
      status: 403,
      requestId,
    })
  }

  const cap = assertCapability(access.actor.role, 'jobs.write')
  if (!cap.ok) {
    return apiErrorResponse({ code: cap.code, message: cap.message, status: 403, requestId })
  }

  try {
    const result = await softDeleteJobContent({
      jobId: access.job.id,
      organizationId: access.actor.organizationId,
      actorUserId: access.actor.userId,
      reason: 'user_forget',
    })
    if (!result.ok) {
      return apiErrorResponse({
        code: result.code,
        message: result.message,
        status: 404,
        requestId,
      })
    }
    return withRequestIdHeader(
      NextResponse.json({
        ok: true,
        job_id: access.job.id,
        original_deleted: result.original_deleted,
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/jobs/[id]/forget',
      method: 'POST',
      organizationId: access.actor.organizationId,
      jobId: id,
      defaultMessage: 'Unable to forget document',
    })
  }
}
