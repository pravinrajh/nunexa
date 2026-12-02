import './test-harness'
import { createHmac } from 'crypto'
import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { fakeDb } from './fake-db'
import { setActiveSession } from './mock-next-auth'
import { POST as checkout } from '@/app/api/billing/checkout/route'
import { POST as confirm } from '@/app/api/billing/confirm/route'
import { POST as razorpayWebhook } from '@/app/api/billing/razorpay/webhook/route'

const ENV_SNAPSHOT = { ...process.env }

function setNodeEnv(val: string) {
  ;(process.env as Record<string, string | undefined>).NODE_ENV = val
}

function signWebhook(body: string, secret: string): string {
  return createHmac('sha256', secret).update(body, 'utf8').digest('hex')
}

function signCheckout(orderId: string, paymentId: string, keySecret: string): string {
  return createHmac('sha256', keySecret).update(`${orderId}|${paymentId}`, 'utf8').digest('hex')
}

describe('Step 2: Razorpay payment security & idempotency', () => {
  beforeEach(async () => {
    fakeDb.reset()
    setActiveSession(null)
    delete process.env.RAZORPAY_KEY_ID
    delete process.env.RAZORPAY_KEY_SECRET
    delete process.env.RAZORPAY_WEBHOOK_SECRET
    delete process.env.ALLOW_TEST_BILLING
    setNodeEnv('test')

    await fakeDb.organization.create({ data: { id: 'org_1', name: 'Org 1', status: 'active' } })
    await fakeDb.organization.create({ data: { id: 'org_2', name: 'Org 2', status: 'active' } })
    await fakeDb.plan.create({ data: { id: 'plan_starter', code: 'starter', name: 'Starter' } })
    await fakeDb.planLimit.create({
      data: {
        id: 'lim_starter',
        planId: 'plan_starter',
        maxPagesPerJob: 50,
        maxFileBytes: 25 * 1024 * 1024,
        priceInrPaise: 49900,
        pagesGranted: 100,
      },
    })
  })

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in ENV_SNAPSHOT)) delete process.env[key]
    }
    Object.assign(process.env, ENV_SNAPSHOT)
  })

  it('fails closed in production when Razorpay keys are unconfigured (no test-mode bypass)', async () => {
    setNodeEnv('production')
    setActiveSession({ user: { id: 'u1', organizationId: 'org_1', role: 'admin' } })

    const coRes = await checkout(
      new NextRequest('http://localhost/api/billing/checkout', {
        method: 'POST',
        body: JSON.stringify({ plan_code: 'starter' }),
      }),
    )
    assert.equal(coRes.status, 503)

    await fakeDb.subscription.create({
      data: {
        id: 'sub_prod_test',
        organizationId: 'org_1',
        planId: 'plan_starter',
        status: 'pending',
        razorpayOrderId: 'order_test_fake123',
        pagesRemainingMonth: 0,
      },
    })
    const confRes = await confirm(
      new NextRequest('http://localhost/api/billing/confirm', {
        method: 'POST',
        body: JSON.stringify({ order_id: 'order_test_fake123' }),
      }),
    )
    assert.equal(confRes.status, 503)
    const sub = await fakeDb.subscription.findUnique({ where: { id: 'sub_prod_test' } })
    assert.equal(sub?.status, 'pending')
  })

  it('fails closed on webhook when RAZORPAY_WEBHOOK_SECRET is unset (even in non-prod)', async () => {
    await fakeDb.subscription.create({
      data: {
        id: 'sub_1',
        organizationId: 'org_1',
        planId: 'plan_starter',
        status: 'pending',
        razorpayOrderId: 'order_real_1',
        pagesRemainingMonth: 0,
      },
    })
    const payload = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: 'pay_1', order_id: 'order_real_1', amount: 49900, currency: 'INR', status: 'captured' },
        },
      },
    })
    const res = await razorpayWebhook(
      new NextRequest('http://localhost/api/billing/razorpay/webhook', {
        method: 'POST',
        body: payload,
      }),
    )
    assert.equal(res.status, 503)
    const sub = await fakeDb.subscription.findUnique({ where: { id: 'sub_1' } })
    assert.equal(sub?.status, 'pending')
  })

  it('verifies webhook HMAC-SHA256 on raw body and rejects missing or forged signatures (401)', async () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = 'wh_sec_super_secret'
    await fakeDb.subscription.create({
      data: {
        id: 'sub_1',
        organizationId: 'org_1',
        planId: 'plan_starter',
        status: 'pending',
        razorpayOrderId: 'order_real_1',
        pagesRemainingMonth: 0,
      },
    })
    const rawBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: 'pay_1', order_id: 'order_real_1', amount: 49900, currency: 'INR', status: 'captured' },
        },
      },
    })

    // Missing header
    const rMissing = await razorpayWebhook(
      new NextRequest('http://localhost/api/billing/razorpay/webhook', {
        method: 'POST',
        body: rawBody,
      }),
    )
    assert.equal(rMissing.status, 401)

    // Invalid signature
    const rBad = await razorpayWebhook(
      new NextRequest('http://localhost/api/billing/razorpay/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': '0'.repeat(64) },
        body: rawBody,
      }),
    )
    assert.equal(rBad.status, 401)

    // Signature for modified whitespace body fails
    const sigValid = signWebhook(rawBody, 'wh_sec_super_secret')
    const rTampered = await razorpayWebhook(
      new NextRequest('http://localhost/api/billing/razorpay/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': sigValid },
        body: rawBody + ' ',
      }),
    )
    assert.equal(rTampered.status, 401)

    // Valid raw body + signature succeeds and activates
    const rOk = await razorpayWebhook(
      new NextRequest('http://localhost/api/billing/razorpay/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': sigValid },
        body: rawBody,
      }),
    )
    assert.equal(rOk.status, 200)
    const sub = await fakeDb.subscription.findUnique({ where: { id: 'sub_1' } })
    assert.equal(sub?.status, 'active')
    assert.equal(sub?.pagesRemainingMonth, 100)
  })

  it('rejects amount/currency/order mismatch in verified webhooks (prevents partial payment activation)', async () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = 'wh_sec_super_secret'
    await fakeDb.subscription.create({
      data: {
        id: 'sub_mismatch',
        organizationId: 'org_1',
        planId: 'plan_starter',
        status: 'pending',
        razorpayOrderId: 'order_real_2',
        pagesRemainingMonth: 0,
      },
    })

    // Underpaid amount (100 paise instead of 49900 paise)
    const lowAmtBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: 'pay_low', order_id: 'order_real_2', amount: 100, currency: 'INR', status: 'captured' },
        },
      },
    })
    const resLow = await razorpayWebhook(
      new NextRequest('http://localhost/api/billing/razorpay/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': signWebhook(lowAmtBody, 'wh_sec_super_secret') },
        body: lowAmtBody,
      }),
    )
    assert.equal(resLow.status, 400)

    // Wrong currency (USD)
    const usdBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: 'pay_usd', order_id: 'order_real_2', amount: 49900, currency: 'USD', status: 'captured' },
        },
      },
    })
    const resUsd = await razorpayWebhook(
      new NextRequest('http://localhost/api/billing/razorpay/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': signWebhook(usdBody, 'wh_sec_super_secret') },
        body: usdBody,
      }),
    )
    assert.equal(resUsd.status, 400)

    // payment.order_id !== order.id
    const crossOrderBody = JSON.stringify({
      event: 'order.paid',
      payload: {
        payment: {
          entity: { id: 'pay_x', order_id: 'order_real_2', amount: 49900, currency: 'INR', status: 'captured' },
        },
        order: {
          entity: { id: 'order_other', amount: 49900, currency: 'INR', status: 'paid' },
        },
      },
    })
    const resCross = await razorpayWebhook(
      new NextRequest('http://localhost/api/billing/razorpay/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': signWebhook(crossOrderBody, 'wh_sec_super_secret') },
        body: crossOrderBody,
      }),
    )
    assert.equal(resCross.status, 400)

    const sub = await fakeDb.subscription.findUnique({ where: { id: 'sub_mismatch' } })
    assert.equal(sub?.status, 'pending')
  })

  it('prevents duplicate activation and zero-balance page replay attacks', async () => {
    process.env.RAZORPAY_KEY_ID = 'rzp_live_key'
    process.env.RAZORPAY_KEY_SECRET = 'rzp_live_secret'
    process.env.RAZORPAY_WEBHOOK_SECRET = 'wh_sec_super_secret'

    await fakeDb.subscription.create({
      data: {
        id: 'sub_replay',
        organizationId: 'org_1',
        planId: 'plan_starter',
        status: 'pending',
        razorpayOrderId: 'order_replay_1',
        pagesRemainingMonth: 0,
      },
    })

    setActiveSession({ user: { id: 'u1', organizationId: 'org_1', role: 'admin' } })
    const sig = signCheckout('order_replay_1', 'pay_replay_1', 'rzp_live_secret')

    // 1) Initial confirm succeeds
    const c1 = await confirm(
      new NextRequest('http://localhost/api/billing/confirm', {
        method: 'POST',
        body: JSON.stringify({ order_id: 'order_replay_1', payment_id: 'pay_replay_1', signature: sig }),
      }),
    )
    assert.equal(c1.status, 200)
    assert.equal((await c1.json()).subscription.pages_remaining, 100)

    // 2) Simulate customer consuming all 100 pages -> pagesRemainingMonth = 0
    await fakeDb.subscription.update({
      where: { id: 'sub_replay' },
      data: { pagesRemainingMonth: 0 },
    })

    // 3) Replay /confirm after pages hit 0 — must remain 0 pages!
    const c2 = await confirm(
      new NextRequest('http://localhost/api/billing/confirm', {
        method: 'POST',
        body: JSON.stringify({ order_id: 'order_replay_1', payment_id: 'pay_replay_1', signature: sig }),
      }),
    )
    assert.equal(c2.status, 200)
    const c2Json = await c2.json()
    assert.equal(c2Json.subscription.already_processed, true)
    assert.equal(c2Json.subscription.pages_remaining, 0)

    // 4) Replay webhook after pages hit 0 — must remain 0 pages!
    const whBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: { id: 'pay_replay_1', order_id: 'order_replay_1', amount: 49900, currency: 'INR', status: 'captured' },
        },
      },
    })
    const whRes = await razorpayWebhook(
      new NextRequest('http://localhost/api/billing/razorpay/webhook', {
        method: 'POST',
        headers: { 'x-razorpay-signature': signWebhook(whBody, 'wh_sec_super_secret') },
        body: whBody,
      }),
    )
    assert.equal(whRes.status, 200)
    assert.equal((await whRes.json()).already_processed, true)
    const subAfter = await fakeDb.subscription.findUnique({ where: { id: 'sub_replay' } })
    assert.equal(subAfter?.pagesRemainingMonth, 0)

    // 5) Reusing the same payment_id on a second pending order fails (409 PAYMENT_REPLAY)
    await fakeDb.subscription.create({
      data: {
        id: 'sub_second',
        organizationId: 'org_1',
        planId: 'plan_starter',
        status: 'pending',
        razorpayOrderId: 'order_replay_2',
        pagesRemainingMonth: 0,
      },
    })
    const badSig = signCheckout('order_replay_2', 'pay_replay_1', 'rzp_live_secret')
    const cReuse = await confirm(
      new NextRequest('http://localhost/api/billing/confirm', {
        method: 'POST',
        body: JSON.stringify({ order_id: 'order_replay_2', payment_id: 'pay_replay_1', signature: badSig }),
      }),
    )
    assert.equal(cReuse.status, 409)
  })

  it('prevents cross-org confirm and enforces admin role while preserving local dev test simulation', async () => {
    setNodeEnv('development')
    setActiveSession({ user: { id: 'u_member', organizationId: 'org_1', role: 'member' } })
    const forbidden = await checkout(
      new NextRequest('http://localhost/api/billing/checkout', {
        method: 'POST',
        body: JSON.stringify({ plan_code: 'starter' }),
      }),
    )
    assert.equal(forbidden.status, 403)

    // Admin local dev test checkout works
    setActiveSession({ user: { id: 'u1', organizationId: 'org_1', role: 'admin' } })
    const co = await checkout(
      new NextRequest('http://localhost/api/billing/checkout', {
        method: 'POST',
        body: JSON.stringify({ plan_code: 'starter' }),
      }),
    )
    assert.equal(co.status, 201)
    const coJson = await co.json()
    assert.equal(coJson.checkout.test_mode, true)
    assert.ok(String(coJson.checkout.order_id).startsWith('order_test_'))

    // Org 2 admin cannot confirm Org 1 order
    setActiveSession({ user: { id: 'u2', organizationId: 'org_2', role: 'admin' } })
    const crossConf = await confirm(
      new NextRequest('http://localhost/api/billing/confirm', {
        method: 'POST',
        body: JSON.stringify({ order_id: coJson.checkout.order_id }),
      }),
    )
    assert.equal(crossConf.status, 404)

    // Org 1 admin confirms local dev test order
    setActiveSession({ user: { id: 'u1', organizationId: 'org_1', role: 'admin' } })
    const okConf = await confirm(
      new NextRequest('http://localhost/api/billing/confirm', {
        method: 'POST',
        body: JSON.stringify({ order_id: coJson.checkout.order_id }),
      }),
    )
    assert.equal(okConf.status, 200)
    assert.equal((await okConf.json()).subscription.pages_remaining, 100)
  })
})
