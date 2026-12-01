import { NextRequest, NextResponse } from 'next/server'
import { activateSubscription, verifyRazorpayWebhookSignature } from '@/backend/billing'

export async function POST(req: NextRequest) {
  const raw = await req.text()
  const signature = req.headers.get('x-razorpay-signature')

  if (process.env.RAZORPAY_WEBHOOK_SECRET) {
    if (!verifyRazorpayWebhookSignature(raw, signature)) {
      return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Bad signature' } }, { status: 401 })
    }
  }

  let payload: { event?: string; payload?: { payment?: { entity?: { order_id?: string; id?: string } } } }
  try {
    payload = JSON.parse(raw)
  } catch {
    return NextResponse.json({ error: { code: 'VALIDATION', message: 'Invalid JSON' } }, { status: 400 })
  }

  if (payload.event === 'payment.captured' || payload.event === 'order.paid') {
    const entity = payload.payload?.payment?.entity
    const orderId = entity?.order_id
    if (orderId) {
      try {
        await activateSubscription({
          orderId,
          paymentId: entity?.id,
          fromWebhook: true,
        })
      } catch {
        /* order may already be active */
      }
    }
  }

  return NextResponse.json({ ok: true })
}
