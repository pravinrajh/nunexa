import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth, jsonError } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { assertCapability, isAssignableRole, normalizeOrgRole } from '@/backend/rbac'

export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, { anyOf: ['org:members', 'usage:read'] })
  if ('error' in result) return withRequestIdHeader(result.error, requestId)

  try {
    const members = await db.organizationMember.findMany({
      where: { organizationId: result.auth.organizationId },
      orderBy: { createdAt: 'asc' },
      include: { user: true },
    })
    return withRequestIdHeader(
      NextResponse.json({
        members: members.map((m) => ({
          id: m.id,
          user_id: m.userId,
          email: m.user.email,
          name: m.user.name,
          role: normalizeOrgRole(m.role),
          created_at: m.createdAt,
        })),
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/org/members',
      method: 'GET',
      organizationId: result.auth.organizationId,
      defaultMessage: 'Unable to list members',
    })
  }
}

export async function PATCH(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'org:members')
  if ('error' in result) return withRequestIdHeader(result.error, requestId)
  if (result.auth.kind !== 'session') {
    return withRequestIdHeader(jsonError('FORBIDDEN', 'Member management requires a signed-in admin', 403), requestId)
  }

  const cap = assertCapability(result.auth.role, 'org.manage_members')
  if (!cap.ok) return withRequestIdHeader(jsonError(cap.code, cap.message, 403), requestId)

  try {
    const body = await req.json().catch(() => ({}))
    const userId = String(body.user_id || '').trim()
    const role = normalizeOrgRole(String(body.role || ''))
    if (!userId || !isAssignableRole(role)) {
      return withRequestIdHeader(jsonError('VALIDATION', 'user_id and valid role required', 400), requestId)
    }
    if (role === 'admin' && result.auth.role !== 'admin') {
      return withRequestIdHeader(jsonError('FORBIDDEN', 'Only admins can assign admin', 403), requestId)
    }
    if (userId === result.auth.userId && role !== 'admin') {
      return withRequestIdHeader(
        jsonError('VALIDATION', 'Cannot demote your own admin membership via this endpoint', 400),
        requestId,
      )
    }

    const member = await db.organizationMember.findFirst({
      where: { organizationId: result.auth.organizationId, userId },
    })
    if (!member) return withRequestIdHeader(jsonError('NOT_FOUND', 'Member not found', 404), requestId)

    const updated = await db.organizationMember.update({
      where: { id: member.id },
      data: { role },
    })
    await db.auditLog.create({
      data: {
        organizationId: result.auth.organizationId,
        actorId: result.auth.userId,
        actorType: 'user',
        action: 'org.member_role_updated',
        resourceType: 'organization_member',
        resourceId: updated.id,
        metadataJson: JSON.stringify({ user_id: userId, role }),
      },
    })
    return withRequestIdHeader(
      NextResponse.json({ member: { id: updated.id, user_id: updated.userId, role: updated.role } }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/org/members',
      method: 'PATCH',
      organizationId: result.auth.organizationId,
      defaultMessage: 'Unable to update member',
    })
  }
}
