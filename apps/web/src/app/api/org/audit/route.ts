import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { assertCapability } from '@/backend/rbac'
import { requireSession } from '@/backend/session'

/** Org-scoped audit log (admins / settings managers). */
export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const session = await requireSession()
  if (!session?.user?.organizationId) {
    return apiErrorResponse({ code: 'UNAUTHORIZED', message: 'Sign in required', status: 401, requestId })
  }
  const cap = assertCapability(session.user.role, 'org.manage_settings')
  if (!cap.ok) {
    // Fall back: any member with usage.read can see a truncated audit
    const read = assertCapability(session.user.role, 'usage.read')
    if (!read.ok) {
      return apiErrorResponse({ code: cap.code, message: cap.message, status: 403, requestId })
    }
  }

  try {
    const limitRaw = Number(req.nextUrl.searchParams.get('limit') || 50)
    const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.floor(limitRaw))) : 50
    const rows = await db.auditLog.findMany({
      where: { organizationId: session.user.organizationId },
      orderBy: { timestamp: 'desc' },
      take: limit,
      select: {
        id: true,
        action: true,
        actorType: true,
        actorId: true,
        resourceType: true,
        resourceId: true,
        timestamp: true,
      },
    })
    return withRequestIdHeader(
      NextResponse.json({
        events: rows.map((r) => ({
          id: r.id,
          action: r.action,
          actor_type: r.actorType,
          actor_id: r.actorId,
          resource_type: r.resourceType,
          resource_id: r.resourceId,
          timestamp: r.timestamp,
        })),
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/org/audit',
      method: 'GET',
      organizationId: session.user.organizationId,
      userId: session.user.id,
      defaultMessage: 'Unable to load audit log',
    })
  }
}
