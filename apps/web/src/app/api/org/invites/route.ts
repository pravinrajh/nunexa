import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth, jsonError } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { assertCapability, isAssignableRole, normalizeOrgRole } from '@/backend/rbac'
import { hashInviteToken, newInviteToken } from '@/backend/invites'

export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'org:members')
  if ('error' in result) return withRequestIdHeader(result.error, requestId)

  try {
    const invites = await db.organizationInvite.findMany({
      where: { organizationId: result.auth.organizationId, status: 'pending' },
      orderBy: { createdAt: 'desc' },
      take: 100,
    })
    return withRequestIdHeader(
      NextResponse.json({
        invites: invites.map((i) => ({
          id: i.id,
          email: i.email,
          role: i.role,
          status: i.status,
          expires_at: i.expiresAt,
          created_at: i.createdAt,
        })),
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/org/invites',
      method: 'GET',
      organizationId: result.auth.organizationId,
      defaultMessage: 'Unable to list invites',
    })
  }
}

export async function POST(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'org:members')
  if ('error' in result) return withRequestIdHeader(result.error, requestId)
  if (result.auth.kind !== 'session') {
    return withRequestIdHeader(jsonError('FORBIDDEN', 'Invites require a signed-in admin', 403), requestId)
  }
  const cap = assertCapability(result.auth.role, 'org.manage_members')
  if (!cap.ok) return withRequestIdHeader(jsonError(cap.code, cap.message, 403), requestId)

  try {
    const body = await req.json().catch(() => ({}))
    const email = String(body.email || '')
      .toLowerCase()
      .trim()
    const role = normalizeOrgRole(String(body.role || 'member'))
    if (!email || !email.includes('@')) {
      return withRequestIdHeader(jsonError('VALIDATION', 'Valid email required', 400), requestId)
    }
    if (!isAssignableRole(role) || role === 'admin') {
      // Prefer elevating after join; invites default to non-admin
      if (role === 'admin') {
        return withRequestIdHeader(
          jsonError('VALIDATION', 'Invite as member/viewer/api then promote to admin', 400),
          requestId,
        )
      }
      return withRequestIdHeader(jsonError('VALIDATION', 'Invalid role', 400), requestId)
    }

    const existingUser = await db.user.findUnique({ where: { email } })
    if (existingUser) {
      const existingMember = await db.organizationMember.findFirst({
        where: {
          organizationId: result.auth.organizationId,
          userId: existingUser.id,
        },
      })
      if (existingMember) {
        return withRequestIdHeader(jsonError('CONFLICT', 'User is already a member', 409), requestId)
      }
    }

    const token = newInviteToken()
    const invite = await db.organizationInvite.create({
      data: {
        organizationId: result.auth.organizationId,
        email,
        role,
        tokenHash: hashInviteToken(token),
        status: 'pending',
        invitedByUserId: result.auth.userId,
        expiresAt: new Date(Date.now() + 7 * 86400_000),
      },
    })

    await db.auditLog.create({
      data: {
        organizationId: result.auth.organizationId,
        actorId: result.auth.userId,
        actorType: 'user',
        action: 'org.invite_created',
        resourceType: 'organization_invite',
        resourceId: invite.id,
        metadataJson: JSON.stringify({ email, role }),
      },
    })

    return withRequestIdHeader(
      NextResponse.json(
        {
          invite: {
            id: invite.id,
            email: invite.email,
            role: invite.role,
            expires_at: invite.expiresAt,
            // Shown once — deliver out-of-band (email provider not wired in this phase)
            token,
          },
          warning: 'Deliver invite.token securely; it is not stored in plaintext.',
        },
        { status: 201 },
      ),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/org/invites',
      method: 'POST',
      organizationId: result.auth.organizationId,
      defaultMessage: 'Unable to create invite',
    })
  }
}
