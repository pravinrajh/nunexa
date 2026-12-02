import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth, jsonError } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { serializeWorkflowRun, syncWorkflowWithJob } from '@/backend/workflows'

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'workflows:read')
  if ('error' in result) return withRequestIdHeader(result.error, requestId)

  try {
    const { id } = await ctx.params
    const run = await db.workflowRun.findFirst({
      where: { id, organizationId: result.auth.organizationId },
      include: { steps: true },
    })
    if (!run) return withRequestIdHeader(jsonError('NOT_FOUND', 'Workflow run not found', 404), requestId)
    return withRequestIdHeader(NextResponse.json({ run: serializeWorkflowRun(run) }), requestId)
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/v1/workflows/runs/[id]',
      method: 'GET',
      organizationId: result.auth.organizationId,
      defaultMessage: 'Unable to fetch workflow run',
    })
  }
}

/** Sync step status from linked job (safe retry / refresh). */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'workflows:write')
  if ('error' in result) return withRequestIdHeader(result.error, requestId)

  try {
    const { id } = await ctx.params
    const run = await db.workflowRun.findFirst({
      where: { id, organizationId: result.auth.organizationId },
    })
    if (!run) return withRequestIdHeader(jsonError('NOT_FOUND', 'Workflow run not found', 404), requestId)

    await syncWorkflowWithJob(run.id)
    const refreshed = await db.workflowRun.findFirst({
      where: { id: run.id, organizationId: result.auth.organizationId },
      include: { steps: true },
    })
    return withRequestIdHeader(
      NextResponse.json({ run: serializeWorkflowRun(refreshed!) }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/v1/workflows/runs/[id]',
      method: 'POST',
      organizationId: result.auth.organizationId,
      defaultMessage: 'Unable to sync workflow run',
    })
  }
}
