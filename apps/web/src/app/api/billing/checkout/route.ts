import { NextRequest, NextResponse } from 'next/server'
import { requireSession } from '@/backend/session'
import { createCheckoutOrder } from '@/backend/billing'

export async function POST(req: NextRequest) {
  const session = await requireSession()
  if (!session) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' } }, { status: 401 })
  }

  const body = await req.json().catch(() => ({}))
  const planCode = String(body.plan_code || 'starter').toLowerCase()

  try {
    const order = await createCheckoutOrder(session.user.organizationId!, planCode)
    return NextResponse.json({ checkout: order }, { status: 201 })
  } catch (e) {
    const err = e as Error & { code?: string }
    const status = err.code === 'VALIDATION' ? 400 : 500
    return NextResponse.json(
      { error: { code: err.code ?? 'INTERNAL', message: err.message } },
      { status },
    )
  }
}
