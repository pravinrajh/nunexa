import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { db } from '@/backend/db'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { logger } from '@/backend/logger'
import { getRawGuestCookieToken, linkGuestSessionOnSignup } from '@/backend/quota'
import { buildIpDimension, enforceRateLimit } from '@/backend/rate-limit'

export async function POST(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const ipRl = await enforceRateLimit({
    policy: 'auth_signup',
    dimensions: [buildIpDimension(req.headers)],
  })
  if (!ipRl.ok) return withRequestIdHeader(ipRl.response, requestId)

  try {
    const body = await req.json().catch(() => ({}))
    const email = (body.email as string | undefined)?.toLowerCase().trim()
    const password = body.password as string | undefined
    const name = (body.name as string | undefined)?.trim() || null
    const orgName =
      (body.orgName as string | undefined)?.trim() ||
      (name ? `${name}'s Organization` : 'My Organization')

    if (!email || !password) {
      return apiErrorResponse({
        code: 'INVALID_INPUT',
        message: 'email and password are required',
        status: 422,
        requestId,
      })
    }
    if (password.length < 8) {
      return apiErrorResponse({
        code: 'WEAK_PASSWORD',
        message: 'Password must be at least 8 characters',
        status: 422,
        requestId,
      })
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return apiErrorResponse({
        code: 'INVALID_EMAIL',
        message: 'Invalid email format',
        status: 422,
        requestId,
      })
    }

    const acctRl = await enforceRateLimit({
      policy: 'auth_signup',
      dimensions: [{ scope: 'account', value: email }],
    })
    if (!acctRl.ok) return withRequestIdHeader(acctRl.response, requestId)

    const existing = await db.user.findUnique({ where: { email } })
    if (existing) {
      return apiErrorResponse({
        code: 'EMAIL_TAKEN',
        message: 'Email already registered',
        status: 409,
        requestId,
      })
    }

    const rawGuestCookie = await getRawGuestCookieToken()
    const passwordHash = await bcrypt.hash(password, 12)

    const { org, user } = await db.$transaction(async (tx) => {
      const createdOrg = await tx.organization.create({
        data: { name: orgName, status: 'active', freeJobsUsed: 0, freeJobsReserved: 0 },
      })
      const createdUser = await tx.user.create({
        data: { email, name, passwordHash, status: 'active', freeJobsUsed: 0 },
      })
      await tx.organizationMember.create({
        data: { organizationId: createdOrg.id, userId: createdUser.id, role: 'admin' },
      })
      await tx.auditLog.create({
        data: {
          organizationId: createdOrg.id,
          actorId: createdUser.id,
          actorType: 'user',
          action: 'auth.signup',
          resourceType: 'organization',
          resourceId: createdOrg.id,
          metadataJson: JSON.stringify({ orgName }),
        },
      })
      await linkGuestSessionOnSignup(tx, {
        rawGuestCookie,
        userId: createdUser.id,
        organizationId: createdOrg.id,
      })
      return { org: createdOrg, user: createdUser }
    })

    logger.info('auth_signup_completed', {
      request_id: requestId,
      route: '/api/auth/signup',
      method: 'POST',
      organization_id: org.id,
      user_id: user.id,
    })

    return withRequestIdHeader(
      NextResponse.json(
        {
          user_id: user.id,
          email: user.email,
          organization_id: org.id,
          organization_name: org.name,
          role: 'admin',
          message: 'Account created. Sign in with your email and password.',
        },
        { status: 201 },
      ),
      requestId,
    )
  } catch (e) {
    if ((e as { code?: string })?.code === 'P2002') {
      return apiErrorResponse({
        code: 'EMAIL_TAKEN',
        message: 'Email already registered',
        status: 409,
        requestId,
      })
    }
    return handleRouteError(e, {
      requestId,
      route: '/api/auth/signup',
      method: 'POST',
      defaultMessage: 'Unable to complete signup',
    })
  }
}
