import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { requirePlatformAdmin } from '@/backend/platform-admin'

export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return withRequestIdHeader(gate.error, requestId)

  try {
    const q = (req.nextUrl.searchParams.get('q') || '').trim().toLowerCase()
    const limitRaw = Number(req.nextUrl.searchParams.get('limit') || 50)
    const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.floor(limitRaw))) : 50

    const users = await db.user.findMany({
      where: q
        ? {
            OR: [
              { email: { contains: q, mode: 'insensitive' } },
              { name: { contains: q, mode: 'insensitive' } },
            ],
          }
        : undefined,
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        email: true,
        name: true,
        status: true,
        createdAt: true,
        freeJobsUsed: true,
        memberships: {
          select: {
            role: true,
            organization: { select: { id: true, name: true, status: true } },
          },
        },
      },
    })

    return withRequestIdHeader(
      NextResponse.json({
        users: users.map((u) => ({
          id: u.id,
          email: u.email,
          name: u.name,
          status: u.status,
          free_jobs_used: u.freeJobsUsed,
          created_at: u.createdAt,
          organizations: u.memberships.map((m) => ({
            id: m.organization.id,
            name: m.organization.name,
            status: m.organization.status,
            role: m.role,
          })),
        })),
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/platform/users',
      method: 'GET',
      userId: gate.userId,
      defaultMessage: 'Unable to list users',
    })
  }
}

/** Suspend / reactivate a user account (platform admin only). */
export async function PATCH(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const gate = await requirePlatformAdmin()
  if (!gate.ok) return withRequestIdHeader(gate.error, requestId)

  try {
    const body = (await req.json()) as { user_id?: string; status?: 'active' | 'suspended' }
    if (!body.user_id || !body.status) {
      return apiErrorResponse({
        code: 'VALIDATION_ERROR',
        message: 'user_id and status (active|suspended) required',
        status: 400,
        requestId,
      })
    }
    if (body.user_id === gate.userId && body.status === 'suspended') {
      return apiErrorResponse({
        code: 'FORBIDDEN',
        message: 'Cannot suspend your own platform admin account',
        status: 403,
        requestId,
      })
    }
    const previous = await db.user.findUnique({
      where: { id: body.user_id },
      select: { status: true },
    })
    const user = await db.user.update({
      where: { id: body.user_id },
      data: { status: body.status },
      select: { id: true, email: true, status: true },
    })
    // Always audit platform mutations. Prefer target's org; fall back to actor's org.
    const membership =
      (await db.organizationMember.findFirst({ where: { userId: user.id } })) ||
      (await db.organizationMember.findFirst({ where: { userId: gate.userId } }))
    if (membership) {
      await db.auditLog.create({
        data: {
          organizationId: membership.organizationId,
          actorId: gate.userId,
          actorType: 'platform_admin',
          action: `platform.user_${body.status}`,
          resourceType: 'user',
          resourceId: user.id,
          metadataJson: JSON.stringify({
            email: user.email,
            by: gate.email,
            previous_status: previous?.status ?? null,
            audited_via: 'platform_admin',
          }),
        },
      })
    }
    return withRequestIdHeader(
      NextResponse.json({ ok: true, user: { id: user.id, email: user.email, status: user.status } }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/platform/users',
      method: 'PATCH',
      userId: gate.userId,
      defaultMessage: 'Unable to update user',
    })
  }
}
