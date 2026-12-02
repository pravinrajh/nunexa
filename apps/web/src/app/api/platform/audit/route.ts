import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { requirePlatformAdmin } from '@/backend/platform-admin'

/** Cross-tenant audit feed for /admin/audit. Metadata payloads are omitted. */
export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return withRequestIdHeader(gate.error, requestId)

  try {
    const orgId = (req.nextUrl.searchParams.get('organization_id') || '').trim()
    const action = (req.nextUrl.searchParams.get('action') || '').trim()
    const limitRaw = Number(req.nextUrl.searchParams.get('limit') || 50)
    const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.floor(limitRaw))) : 50

    const rows = await db.auditLog.findMany({
      where: {
        ...(orgId ? { organizationId: orgId } : {}),
        ...(action ? { action: { contains: action } } : {}),
      },
      orderBy: { timestamp: 'desc' },
      take: limit,
      select: {
        id: true,
        organizationId: true,
        actorId: true,
        actorType: true,
        action: true,
        resourceType: true,
        resourceId: true,
        timestamp: true,
      },
    })

    return withRequestIdHeader(
      NextResponse.json({
        events: rows.map((r) => ({
          id: r.id,
          organization_id: r.organizationId,
          actor_type: r.actorType,
          actor_id: r.actorId,
          action: r.action,
          resource_type: r.resourceType,
          resource_id: r.resourceId,
          timestamp: r.timestamp,
        })),
        note: 'Audit actions only — metadataJson is not exposed in platform admin.',
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/platform/audit',
      method: 'GET',
      userId: gate.userId,
      defaultMessage: 'Unable to load platform audit',
    })
  }
}
