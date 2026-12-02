import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import {
  ensureBuiltinWorkflows,
  serializeWorkflowDefinition,
} from '@/backend/workflows'

export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'workflows:read')
  if ('error' in result) return withRequestIdHeader(result.error, requestId)

  try {
    await ensureBuiltinWorkflows(result.auth.organizationId)
    const rows = await db.workflowDefinition.findMany({
      where: { organizationId: result.auth.organizationId, isActive: true },
      orderBy: [{ documentType: 'asc' }, { name: 'asc' }],
    })
    return withRequestIdHeader(
      NextResponse.json({ workflows: rows.map(serializeWorkflowDefinition) }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/v1/workflows',
      method: 'GET',
      organizationId: result.auth.organizationId,
      defaultMessage: 'Unable to list workflows',
    })
  }
}
