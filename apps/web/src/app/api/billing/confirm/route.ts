import { NextRequest, NextResponse } from 'next/server'
import { requireSession } from '@/backend/session'
import { activateSubscription, razorpayConfigured } from '@/backend/billing'
import { db } from '@/backend/db'

/**
 * Confirm payment after Razorpay Checkout success, or complete local test checkout.
 * Body: { order_id, payment_id?, signature? } — in test_mode payment_id/signature optional.
 */
export async function POST(req: NextRequest) {
  const session = await requireSession()
  if (!session) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' } }, { status: 401 })
  }

  const body = await req.json().catch(() => ({}))
  const orderId = String(body.order_id || '')
  if (!orderId) {
    return NextResponse.json({ error: { code: 'VALIDATION', message: 'order_id required' } }, { status: 400 })
  }

  const pending = await db.subscription.findFirst({
    where: { razorpayOrderId: orderId, organizationId: session.user.organizationId! },
  })
  if (!pending) {
    return NextResponse.json({ error: { code: 'NOT_FOUND', message: 'Order not found' } }, { status: 404 })
  }

  if (razorpayConfigured() && (!body.payment_id || !body.signature)) {
    return NextResponse.json(
      { error: { code: 'VALIDATION', message: 'payment_id and signature required' } },
      { status: 400 },
    )
  }

  try {
    const sub = await activateSubscription({
      orderId,
      paymentId: body.payment_id,
      signature: body.signature,
    })
    return NextResponse.json({
      subscription: {
        id: sub.id,
        plan_code: sub.plan.code,
        status: sub.status,
        pages_remaining: sub.pagesRemainingMonth,
        period_end: sub.currentPeriodEnd,
        test_mode: !razorpayConfigured(),
      },
    })
  } catch (e) {
    const err = e as Error & { code?: string }
    const status = err.code === 'UNAUTHORIZED' ? 401 : err.code === 'NOT_FOUND' ? 404 : 400
    return NextResponse.json(
      { error: { code: err.code ?? 'INTERNAL', message: err.message } },
      { status },
    )
  }
}
