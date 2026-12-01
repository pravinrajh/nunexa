import { createHmac, randomBytes, timingSafeEqual } from 'crypto'
import { db } from '@/backend/db'
import { ensurePlansSeeded, getPlanByCode } from '@/backend/plans'

export function razorpayConfigured(): boolean {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET)
}

export function estimateCostInr(modelUsed: string | null | undefined, billablePages: number): number {
  const pages = Math.max(1, billablePages)
  const m = (modelUsed || '').toLowerCase()
  if (m.startsWith('rules:')) return 0
  if (m.includes('heuristic')) return Number((0.01 * pages).toFixed(4))
  if (m.includes('gemini')) return Number((0.08 * pages).toFixed(4))
  if (m.includes('gpt') || m.includes('openai')) return Number((0.2 * pages).toFixed(4))
  return Number((0.05 * pages).toFixed(4))
}

export async function getActiveSubscription(organizationId: string) {
  return db.subscription.findFirst({
    where: {
      organizationId,
      status: 'active',
      OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: new Date() } }],
    },
    include: { plan: { include: { limits: true } } },
    orderBy: { createdAt: 'desc' },
  })
}

export async function createCheckoutOrder(organizationId: string, planCode: string) {
  await ensurePlansSeeded()
  const plan = await getPlanByCode(planCode)
  if (!plan?.limits || (plan.limits.priceInrPaise ?? 0) <= 0) {
    throw Object.assign(new Error('Unknown or free plan'), { code: 'VALIDATION' })
  }

  const amount = plan.limits.priceInrPaise
  const receipt = `nx_${Date.now().toString(36)}`

  let razorpayOrderId: string
  let keyId: string | null = process.env.RAZORPAY_KEY_ID ?? null

  if (razorpayConfigured()) {
    const auth = Buffer.from(
      `${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`,
    ).toString('base64')
    const res = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount,
        currency: 'INR',
        receipt,
        notes: { organization_id: organizationId, plan_code: plan.code },
      }),
    })
    const data = await res.json()
    if (!res.ok) {
      throw Object.assign(new Error(data?.error?.description || 'Razorpay order failed'), {
        code: 'RAZORPAY_ERROR',
      })
    }
    razorpayOrderId = data.id
  } else {
    // Local test mode — no Razorpay keys
    razorpayOrderId = `order_test_${randomBytes(8).toString('hex')}`
    keyId = null
  }

  const periodEnd = new Date()
  periodEnd.setDate(periodEnd.getDate() + 30)

  const sub = await db.subscription.create({
    data: {
      organizationId,
      planId: plan.id,
      status: 'pending',
      razorpayOrderId,
      currentPeriodEnd: periodEnd,
      pagesRemainingMonth: 0,
    },
  })

  return {
    subscription_id: sub.id,
    order_id: razorpayOrderId,
    amount_paise: amount,
    currency: 'INR',
    plan_code: plan.code,
    plan_name: plan.name,
    pages_granted: plan.limits.pagesGranted,
    key_id: keyId,
    test_mode: !razorpayConfigured(),
  }
}

export async function activateSubscription(opts: {
  orderId: string
  paymentId?: string | null
  signature?: string | null
  /** When true, skip checkout HMAC (webhook already verified). */
  fromWebhook?: boolean
}) {
  const sub = await db.subscription.findFirst({
    where: { razorpayOrderId: opts.orderId },
    include: { plan: { include: { limits: true } } },
  })
  if (!sub) {
    throw Object.assign(new Error('Order not found'), { code: 'NOT_FOUND' })
  }
  if (sub.status === 'active' && sub.pagesRemainingMonth > 0) {
    return sub
  }

  if (razorpayConfigured() && !opts.fromWebhook) {
    if (!opts.paymentId || !opts.signature) {
      throw Object.assign(new Error('payment_id and signature required'), { code: 'VALIDATION' })
    }
    const payload = `${opts.orderId}|${opts.paymentId}`
    const expected = createHmac('sha256', process.env.RAZORPAY_KEY_SECRET!)
      .update(payload)
      .digest('hex')
    const a = Buffer.from(expected)
    const b = Buffer.from(opts.signature)
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw Object.assign(new Error('Invalid payment signature'), { code: 'UNAUTHORIZED' })
    }
  }

  const pages = sub.plan.limits?.pagesGranted ?? 0
  const periodEnd = new Date()
  periodEnd.setDate(periodEnd.getDate() + 30)

  return db.subscription.update({
    where: { id: sub.id },
    data: {
      status: 'active',
      razorpayPaymentId: opts.paymentId ?? `pay_test_${randomBytes(6).toString('hex')}`,
      razorpaySignature: opts.signature ?? 'test',
      pagesRemainingMonth: pages,
      currentPeriodEnd: periodEnd,
    },
    include: { plan: { include: { limits: true } } },
  })
}

export async function consumePages(organizationId: string, pages: number) {
  const sub = await getActiveSubscription(organizationId)
  if (!sub) return null
  const next = Math.max(0, sub.pagesRemainingMonth - Math.max(1, pages))
  return db.subscription.update({
    where: { id: sub.id },
    data: { pagesRemainingMonth: next },
  })
}

export function verifyRazorpayWebhookSignature(rawBody: string, signature: string | null): boolean {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET
  if (!secret || !signature) return false
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex')
  try {
    const a = Buffer.from(expected)
    const b = Buffer.from(signature)
    return a.length === b.length && timingSafeEqual(a, b)
  } catch {
    return false
  }
}
