import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth, jsonError } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'

/** List memberships for the signed-in user. */
export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req)
  if ('error' in result) return withRequestIdHeader(result.error, requestId)
  if (result.auth.kind !== 'session') {
    return withRequestIdHeader(jsonError('FORBIDDEN', 'Organization switch requires session auth', 403), requestId)
  }

  try {
    const memberships = await db.organizationMember.findMany({
      where: { userId: result.auth.userId },
      include: { organization: true },
      orderBy: { createdAt: 'asc' },
    })
    const active = memberships.filter(
      (m) => m.organization && (m.organization as { status?: string }).status === 'active',
    )
    return withRequestIdHeader(
      NextResponse.json({
        active_organization_id: result.auth.organizationId,
        memberships: active.map((m) => ({
          organization_id: m.organizationId,
          organization_name: (m.organization as { name: string }).name,
          role: m.role,
        })),
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/org/switch',
      method: 'GET',
      defaultMessage: 'Unable to list memberships',
    })
  }
}

/** Set active organization cookie (nunexa_active_org). */
export async function POST(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req)
  if ('error' in result) return withRequestIdHeader(result.error, requestId)
  if (result.auth.kind !== 'session') {
    return withRequestIdHeader(jsonError('FORBIDDEN', 'Organization switch requires session auth', 403), requestId)
  }

  try {
    const body = await req.json().catch(() => ({}))
    const organizationId = String(body.organization_id || '').trim()
    if (!organizationId) {
      return withRequestIdHeader(jsonError('VALIDATION', 'organization_id required', 400), requestId)
    }
    const membership = await db.organizationMember.findFirst({
      where: { userId: result.auth.userId, organizationId },
      include: { organization: true },
    })
    const orgStatus = (membership?.organization as { status?: string } | null)?.status
    if (!membership || orgStatus !== 'active') {
      return withRequestIdHeader(jsonError('FORBIDDEN', 'Not a member of that organization', 403), requestId)
    }

    const res = NextResponse.json({
      ok: true,
      organization_id: organizationId,
      role: membership.role,
    })
    res.cookies.set('nunexa_active_org', organizationId, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 60 * 60 * 24 * 365,
    })
    return withRequestIdHeader(res, requestId)
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/org/switch',
      method: 'POST',
      defaultMessage: 'Unable to switch organization',
    })
  }
}
