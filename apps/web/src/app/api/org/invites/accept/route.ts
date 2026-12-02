import { NextRequest, NextResponse } from 'next/server'
import { hashInviteToken } from '@/backend/invites'
import { requireApiAuth, jsonError } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { normalizeOrgRole } from '@/backend/rbac'

export async function POST(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  // Accepting requires a signed-in user (session); API keys cannot accept invites
  const result = await requireApiAuth(req)
  if ('error' in result) return withRequestIdHeader(result.error, requestId)
  if (result.auth.kind !== 'session') {
    return withRequestIdHeader(jsonError('FORBIDDEN', 'Sign in to accept an invite', 403), requestId)
  }

  try {
    const body = await req.json().catch(() => ({}))
    const token = String(body.token || '').trim()
    if (!token) return withRequestIdHeader(jsonError('VALIDATION', 'token is required', 400), requestId)

    const invite = await db.organizationInvite.findFirst({
      where: { tokenHash: hashInviteToken(token), status: 'pending' },
    })
    if (!invite) return withRequestIdHeader(jsonError('NOT_FOUND', 'Invite not found', 404), requestId)
    if (invite.expiresAt.getTime() < Date.now()) {
      await db.organizationInvite.update({
        where: { id: invite.id },
        data: { status: 'expired' },
      })
      return withRequestIdHeader(jsonError('INVITE_EXPIRED', 'Invite has expired', 410), requestId)
    }

    const user = await db.user.findUnique({ where: { id: result.auth.userId } })
    if (!user || user.email.toLowerCase() !== invite.email.toLowerCase()) {
      return withRequestIdHeader(
        jsonError('FORBIDDEN', 'Signed-in email does not match invite', 403),
        requestId,
      )
    }

    const existing = await db.organizationMember.findFirst({
      where: { organizationId: invite.organizationId, userId: user.id },
    })
    if (!existing) {
      await db.organizationMember.create({
        data: {
          organizationId: invite.organizationId,
          userId: user.id,
          role: normalizeOrgRole(invite.role),
        },
      })
    }

    await db.organizationInvite.update({
      where: { id: invite.id },
      data: { status: 'accepted', acceptedAt: new Date() },
    })

    return withRequestIdHeader(
      NextResponse.json({
        ok: true,
        organization_id: invite.organizationId,
        role: normalizeOrgRole(invite.role),
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/org/invites/accept',
      method: 'POST',
      defaultMessage: 'Unable to accept invite',
    })
  }
}
