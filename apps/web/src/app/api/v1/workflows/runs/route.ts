import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth, jsonError } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import {
  decodeCreatedAtCursor,
  nextCursorFromRows,
  parseCursorPagination,
} from '@/backend/pagination'
import { ensureBuiltinWorkflows, serializeWorkflowRun, startWorkflowRun } from '@/backend/workflows'

export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'workflows:read')
  if ('error' in result) return withRequestIdHeader(result.error, requestId)

  try {
    const { limit, cursor } = parseCursorPagination(req.nextUrl.searchParams)
    const decoded = decodeCreatedAtCursor(cursor)
    const rows = await db.workflowRun.findMany({
      where: {
        organizationId: result.auth.organizationId,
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
      include: { steps: true },
    })
    return withRequestIdHeader(
      NextResponse.json({
        runs: rows.map(serializeWorkflowRun),
        next_cursor: nextCursorFromRows(rows, limit),
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/v1/workflows/runs',
      method: 'GET',
      organizationId: result.auth.organizationId,
      defaultMessage: 'Unable to list workflow runs',
    })
  }
}

/**
 * Attach a workflow run to an existing org-scoped job.
 * Job must already exist (quota already reserved via /extractions or /jobs).
 */
export async function POST(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'workflows:write')
  if ('error' in result) return withRequestIdHeader(result.error, requestId)

  try {
    const body = await req.json().catch(() => ({}))
    const jobId = String(body.job_id || '').trim()
    const workflowId = String(body.workflow_id || body.workflow_definition_id || '').trim()
    const workflowCode = String(body.workflow_code || '').trim()
    const idempotencyKey =
      typeof body.idempotency_key === 'string'
        ? body.idempotency_key.trim()
        : req.headers.get('idempotency-key')?.trim() || null

    if (!jobId) {
      return withRequestIdHeader(jsonError('VALIDATION', 'job_id is required', 400), requestId)
    }

    await ensureBuiltinWorkflows(result.auth.organizationId)

    let definitionId = workflowId
    if (!definitionId && workflowCode) {
      const def = await db.workflowDefinition.findFirst({
        where: {
          organizationId: result.auth.organizationId,
          code: workflowCode,
          isActive: true,
        },
        orderBy: { version: 'desc' },
      })
      if (!def) {
        return apiErrorResponse({
          code: 'WORKFLOW_NOT_FOUND',
          message: 'Workflow definition not found',
          status: 404,
          requestId,
        })
      }
      definitionId = def.id
    }
    if (!definitionId) {
      return withRequestIdHeader(
        jsonError('VALIDATION', 'workflow_id or workflow_code is required', 400),
        requestId,
      )
    }

    const run = await startWorkflowRun({
      organizationId: result.auth.organizationId,
      workflowDefinitionId: definitionId,
      jobId,
      idempotencyKey,
      input: typeof body.input === 'object' && body.input ? body.input : {},
    })

    const full = await db.workflowRun.findUnique({
      where: { id: run.id },
      include: { steps: true },
    })

    return withRequestIdHeader(
      NextResponse.json({ run: serializeWorkflowRun(full || run) }, { status: 201 }),
      requestId,
    )
  } catch (e) {
    const err = e as { code?: string; status?: number; message?: string }
    if (err.code === 'NOT_FOUND') {
      return apiErrorResponse({
        code: 'NOT_FOUND',
        message: err.message || 'Not found',
        status: err.status || 404,
        requestId,
      })
    }
    return handleRouteError(e, {
      requestId,
      route: '/api/v1/workflows/runs',
      method: 'POST',
      organizationId: result.auth.organizationId,
      defaultMessage: 'Unable to start workflow run',
    })
  }
}
