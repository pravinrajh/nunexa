import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { requirePlatformAdmin } from '@/backend/platform-admin'

export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return withRequestIdHeader(gate.error, requestId)

  try {
    const q = (req.nextUrl.searchParams.get('q') || '').trim().toLowerCase()
    const limitRaw = Number(req.nextUrl.searchParams.get('limit') || 50)
    const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.floor(limitRaw))) : 50

    const orgs = await db.organization.findMany({
      where: q ? { name: { contains: q, mode: 'insensitive' } } : undefined,
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        name: true,
        status: true,
        retentionDays: true,
        freeJobsUsed: true,
        createdAt: true,
        _count: { select: { members: true, jobs: true, apiKeys: true } },
        subscriptions: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            status: true,
            purchaseKind: true,
            pagesRemainingMonth: true,
            plan: { select: { code: true, name: true } },
          },
        },
      },
    })

    return withRequestIdHeader(
      NextResponse.json({
        organizations: orgs.map((o) => ({
          id: o.id,
          name: o.name,
          status: o.status,
          retention_days: o.retentionDays,
          free_jobs_used: o.freeJobsUsed,
          member_count: o._count.members,
          job_count: o._count.jobs,
          api_key_count: o._count.apiKeys,
          latest_subscription: o.subscriptions[0]
            ? {
                status: o.subscriptions[0].status,
                purchase_kind: o.subscriptions[0].purchaseKind,
                plan_code: o.subscriptions[0].plan.code,
                plan_name: o.subscriptions[0].plan.name,
                pages_remaining_month: o.subscriptions[0].pagesRemainingMonth,
              }
            : null,
          created_at: o.createdAt,
        })),
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/platform/organizations',
      method: 'GET',
      userId: gate.userId,
      defaultMessage: 'Unable to list organizations',
    })
  }
}
