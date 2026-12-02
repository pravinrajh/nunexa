import './test-harness'
import { createHmac } from 'crypto'
import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { fakeDb } from './fake-db'
import { setActiveSession } from './mock-next-auth'
import { resetRateLimitProvider } from '@/backend/rate-limit'
import { cancelSubscription, createCheckoutOrder } from '@/backend/billing'
import { ensurePlansSeeded } from '@/backend/plans'
import { POST as razorpayWebhook } from '@/app/api/billing/razorpay/webhook/route'

const ENV_SNAPSHOT = { ...process.env }

function signWebhook(body: string, secret: string): string {
  return createHmac('sha256', secret).update(body, 'utf8').digest('hex')
}

describe('Phase 3 WS4: Payment & Razorpay lifecycle integrity + PaymentEvent inbox', () => {
  const WH_SECRET = 'wh_p3_secret_key'

  beforeEach(async () => {
    fakeDb.reset()
    setActiveSession(null)
    resetRateLimitProvider()
    delete process.env.RAZORPAY_KEY_ID
    delete process.env.RAZORPAY_KEY_SECRET
    process.env.RAZORPAY_WEBHOOK_SECRET = WH_SECRET
    ;(process.env as Record<string, string | undefined>).NODE_ENV = 'test'

    await fakeDb.organization.create({
      data: { id: 'org_pay', name: 'Pay Org', status: 'active' },
    })
    await fakeDb.user.create({
      data: { id: 'u_pay', email: 'pay@example.com', passwordHash: 'h', status: 'active' },
    })
    await fakeDb.organizationMember.create({
      data: { organizationId: 'org_pay', userId: 'u_pay', role: 'admin' },
    })
    await ensurePlansSeeded()
  })

  afterEach(() => {
    for (const k of Object.keys(process.env)) {
      if (!(k in ENV_SNAPSHOT)) delete process.env[k]
    }
    Object.assign(process.env, ENV_SNAPSHOT)
  })

  it('snapshots expectedAmountPaise on order creation and validates against snapshot even if PlanLimit changes later', async () => {
    const order = await createCheckoutOrder('org_pay', 'pack_100')
    assert.equal(order.amount_paise, 49900)
    assert.equal(order.currency, 'INR')

    // Change PlanLimit price AFTER order creation (e.g. price hike to ₹699)
    const packPlan = await fakeDb.plan.findUnique({ where: { code: 'pack_100' } })
    await fakeDb.planLimit.update({
      where: { planId: packPlan!.id },
      data: { priceInrPaise: 69900 },
    })

    // Original ₹499 payment still fulfills cleanly because order snapshotted 49900 paise!
    const raw = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_snap_1',
            order_id: order.order_id,
            amount: 49900,
            currency: 'INR',
            status: 'captured',
          },
        },
      },
    })
    const res = await razorpayWebhook(
      new NextRequest('http://localhost/api/billing/razorpay/webhook', {
        method: 'POST',
        headers: {
          'x-razorpay-signature': signWebhook(raw, WH_SECRET),
          'x-razorpay-event-id': 'evt_snap_001',
        },
        body: raw,
      }),
    )
    assert.equal(res.status, 200)
    const lots = await fakeDb.creditLot.findMany({ where: { organizationId: 'org_pay' } })
    assert.equal(lots.length, 1)
    assert.equal(lots[0].remainingPages, 100)
  })

  it('deduplicates duplicate webhook deliveries via PaymentEvent inbox and handles out-of-order events safely', async () => {
    const order = await createCheckoutOrder('org_pay', 'starter')
    const capturedBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_ooo_1',
            order_id: order.order_id,
            amount: 49900,
            currency: 'INR',
            status: 'captured',
          },
        },
      },
    })

    // 1) First webhook delivery -> processed
    const r1 = await razorpayWebhook(
      new NextRequest('http://localhost/api/billing/razorpay/webhook', {
        method: 'POST',
        headers: {
          'x-razorpay-signature': signWebhook(capturedBody, WH_SECRET),
          'x-razorpay-event-id': 'evt_cap_001',
        },
        body: capturedBody,
      }),
    )
    assert.equal(r1.status, 200)
    assert.equal((await r1.json()).already_processed, false)

    // 2) Exact duplicate webhook delivery (`evt_cap_001`) -> deduplicated immediately by PaymentEvent inbox!
    const r2 = await razorpayWebhook(
      new NextRequest('http://localhost/api/billing/razorpay/webhook', {
        method: 'POST',
        headers: {
          'x-razorpay-signature': signWebhook(capturedBody, WH_SECRET),
          'x-razorpay-event-id': 'evt_cap_001',
        },
        body: capturedBody,
      }),
    )
    assert.equal(r2.status, 200)
    assert.equal((await r2.json()).already_processed, true)
    assert.equal(await fakeDb.creditLot.count({ where: { organizationId: 'org_pay' } }), 1)

    // 3) Out-of-order `payment.failed` arriving AFTER `payment.captured` MUST NOT deactivate the active subscription!
    const failedLateBody = JSON.stringify({
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: 'pay_failed_attempt_0',
            order_id: order.order_id,
            amount: 49900,
            currency: 'INR',
            status: 'failed',
            error_code: 'BAD_REQUEST_ERROR',
          },
        },
      },
    })
    const rLateFail = await razorpayWebhook(
      new NextRequest('http://localhost/api/billing/razorpay/webhook', {
        method: 'POST',
        headers: {
          'x-razorpay-signature': signWebhook(failedLateBody, WH_SECRET),
          'x-razorpay-event-id': 'evt_fail_late_001',
        },
        body: failedLateBody,
      }),
    )
    assert.equal(rLateFail.status, 200)
    const subAfterLateFail = await fakeDb.subscription.findUnique({
      where: { id: order.subscription_id },
    })
    assert.equal(subAfterLateFail?.status, 'active')

    // 4) Customer cancels subscription; out-of-order `order.paid` arriving AFTER cancellation must NOT reactivate it!
    await cancelSubscription({
      subscriptionId: order.subscription_id,
      organizationId: 'org_pay',
      reason: 'user_canceled',
    })
    const orderPaidLateBody = JSON.stringify({
      event: 'order.paid',
      payload: {
        payment: {
          entity: {
            id: 'pay_ooo_1',
            order_id: order.order_id,
            amount: 49900,
            currency: 'INR',
            status: 'captured',
          },
        },
        order: {
          entity: {
            id: order.order_id,
            amount: 49900,
            amount_paid: 49900,
            currency: 'INR',
            status: 'paid',
          },
        },
      },
    })
    const rOrderPaidLate = await razorpayWebhook(
      new NextRequest('http://localhost/api/billing/razorpay/webhook', {
        method: 'POST',
        headers: {
          'x-razorpay-signature': signWebhook(orderPaidLateBody, WH_SECRET),
          'x-razorpay-event-id': 'evt_order_paid_late_001',
        },
        body: orderPaidLateBody,
      }),
    )
    assert.equal(rOrderPaidLate.status, 200)
    assert.equal((await rOrderPaidLate.json()).already_processed, true)
    const subAfterLatePaid = await fakeDb.subscription.findUnique({
      where: { id: order.subscription_id },
    })
    assert.equal(subAfterLatePaid?.status, 'canceled')
    assert.equal(await fakeDb.creditLot.count({ where: { organizationId: 'org_pay' } }), 1)
  })

  it('does not grant credits on payment.failed and supports safe webhook retry after transient DB failure', async () => {
    // 1) Genuine payment.failed on pending order -> marks failed, grants 0 credits
    const failOrder = await createCheckoutOrder('org_pay', 'starter')
    const failBody = JSON.stringify({
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: 'pay_fail_real',
            order_id: failOrder.order_id,
            amount: 49900,
            currency: 'INR',
            status: 'failed',
          },
        },
      },
    })
    const rFail = await razorpayWebhook(
      new NextRequest('http://localhost/api/billing/razorpay/webhook', {
        method: 'POST',
        headers: {
          'x-razorpay-signature': signWebhook(failBody, WH_SECRET),
          'x-razorpay-event-id': 'evt_fail_real_1',
        },
        body: failBody,
      }),
    )
    assert.equal(rFail.status, 200)
    const failedSub = await fakeDb.subscription.findUnique({
      where: { id: failOrder.subscription_id },
    })
    assert.equal(failedSub?.status, 'failed')
    assert.equal(await fakeDb.creditLot.count({ where: { organizationId: 'org_pay' } }), 0)

    // 2) Transient DB error during entitlement creation marks PaymentEvent `failed` (not `processed`!) and returns 500,
    // allowing Razorpay's retry delivery to succeed and fulfill cleanly!
    const retryOrder = await createCheckoutOrder('org_pay', 'pack_100')
    const okBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_retry_ok_1',
            order_id: retryOrder.order_id,
            amount: 49900,
            currency: 'INR',
            status: 'captured',
          },
        },
      },
    })

    const origLotCreate = fakeDb.creditLot.create
    fakeDb.creditLot.create = async () => {
      throw new Error('transient DB serialization failure')
    }
    try {
      const firstAttempt = await razorpayWebhook(
        new NextRequest('http://localhost/api/billing/razorpay/webhook', {
          method: 'POST',
          headers: {
            'x-razorpay-signature': signWebhook(okBody, WH_SECRET),
            'x-razorpay-event-id': 'evt_retry_db_1',
          },
          body: okBody,
        }),
      )
      assert.equal(firstAttempt.status, 500)
    } finally {
      fakeDb.creditLot.create = origLotCreate
    }

    // Transaction rolled back -> subscription is still `pending`, PaymentEvent is `failed` with attempts=1!
    const subMid = await fakeDb.subscription.findUnique({
      where: { id: retryOrder.subscription_id },
    })
    assert.equal(subMid?.status, 'pending')
    const evtMid = await fakeDb.paymentEvent.findUnique({
      where: { providerEventId: 'rzp_evt:evt_retry_db_1' },
    })
    assert.equal(evtMid?.status, 'failed')
    assert.equal(evtMid?.attempts, 1)

    // Razorpay retries the exact same webhook (`evt_retry_db_1`) -> succeeds (`attempts = 2`, `status = 'processed'`)!
    const secondAttempt = await razorpayWebhook(
      new NextRequest('http://localhost/api/billing/razorpay/webhook', {
        method: 'POST',
        headers: {
          'x-razorpay-signature': signWebhook(okBody, WH_SECRET),
          'x-razorpay-event-id': 'evt_retry_db_1',
        },
        body: okBody,
      }),
    )
    assert.equal(secondAttempt.status, 200)

    const evtFinal = await fakeDb.paymentEvent.findUnique({
      where: { providerEventId: 'rzp_evt:evt_retry_db_1' },
    })
    assert.equal(evtFinal?.status, 'processed')
    assert.equal(evtFinal?.attempts, 2)
    assert.equal(await fakeDb.creditLot.count({ where: { organizationId: 'org_pay' } }), 1)
  })
})
