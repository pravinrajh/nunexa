import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { db } from '@/backend/db'

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    const email = (body.email as string | undefined)?.toLowerCase().trim()
    const password = body.password as string | undefined
    const name = (body.name as string | undefined)?.trim() || null
    const orgName =
      (body.orgName as string | undefined)?.trim() ||
      (name ? `${name}'s Organization` : 'My Organization')

    if (!email || !password) {
      return NextResponse.json(
        { error: { code: 'INVALID_INPUT', message: 'email and password are required' } },
        { status: 422 },
      )
    }
    if (password.length < 8) {
      return NextResponse.json(
        { error: { code: 'WEAK_PASSWORD', message: 'Password must be at least 8 characters' } },
        { status: 422 },
      )
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json(
        { error: { code: 'INVALID_EMAIL', message: 'Invalid email format' } },
        { status: 422 },
      )
    }

    const existing = await db.user.findUnique({ where: { email } })
    if (existing) {
      return NextResponse.json(
        { error: { code: 'EMAIL_TAKEN', message: 'Email already registered' } },
        { status: 409 },
      )
    }

    const passwordHash = await bcrypt.hash(password, 12)
    const org = await db.organization.create({
      data: { name: orgName, status: 'active' },
    })
    const user = await db.user.create({
      data: { email, name, passwordHash, status: 'active' },
    })
    await db.organizationMember.create({
      data: { organizationId: org.id, userId: user.id, role: 'admin' },
    })
    await db.auditLog.create({
      data: {
        organizationId: org.id,
        actorId: user.id,
        actorType: 'user',
        action: 'auth.signup',
        resourceType: 'organization',
        resourceId: org.id,
        metadataJson: JSON.stringify({ email, orgName }),
      },
    })

    return NextResponse.json(
      {
        user_id: user.id,
        email: user.email,
        organization_id: org.id,
        organization_name: org.name,
        role: 'admin',
        message: 'Account created. Sign in with your email and password.',
      },
      { status: 201 },
    )
  } catch (e) {
    console.error('[signup]', e)
    return NextResponse.json(
      { error: { code: 'INTERNAL', message: e instanceof Error ? e.message : 'Unknown' } },
      { status: 500 },
    )
  }
}
