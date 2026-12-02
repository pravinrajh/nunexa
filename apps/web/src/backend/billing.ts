import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto'
import { db } from '@/backend/db'
import {
  expireDueEntitlements,
  grantCreditLot,
  sortSpendableCreditLots,
  syncLinkedSubscriptionBalance,
} from '@/backend/entitlements'
import {
  appendLedgerEntry,
  estimateCostPaise,
  paiseToInr,
} from '@/backend/ledger'
import { ensurePlansSeeded, getPlanByCode } from '@/backend/plans'

export function isProductionEnv(): boolean {
  return process.env.NODE_ENV === 'production'
}

export function razorpayConfigured(): boolean {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET)
}

export function razorpayWebhookConfigured(): boolean {
  return Boolean(process.env.RAZORPAY_WEBHOOK_SECRET)
}

export function isLocalTestBillingAllowed(): boolean {
  return !isProductionEnv() && !razorpayConfigured() && process.env.ALLOW_TEST_BILLING !== 'false'
}

/**
 * Estimate cost in INR decimal (derived strictly from exact integer paise).
 */
export function estimateCostInr(modelUsed: string | null | undefined, billablePages: number): number {
  return paiseToInr(estimateCostPaise(modelUsed, Math.max(1, billablePages)))
}

export async function getActiveSubscription(organizationId: string) {
  const now = new Date()
  return db.subscription.findFirst({
    where: {
      organizationId,
      purchaseKind: 'subscription',
      status: 'active',
      OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }],
    },
    include: { plan: { include: { limits: true } } },
    orderBy: { createdAt: 'desc' },
  })
}

/**
 * Create a checkout order mapped strictly to one organization and one plan or page pack.
 * Persists `expectedAmountPaise`, `expectedCurrency = 'INR'`, `grantedPages`, and `purchaseKind`
 * BEFORE accepting payment so later price changes cannot alter order validation.
 */
export async function createCheckoutOrder(
  organizationId: string,
  planCode: string,
  opts?: { idempotencyKey?: string | null },
) {
  if (!razorpayConfigured() && !isLocalTestBillingAllowed()) {
    throw Object.assign(new Error('Payment gateway is not configured'), {
      code: 'BILLING_UNAVAILABLE',
    })
  }

  await ensurePlansSeeded()
  const plan = await getPlanByCode(planCode)
  if (!plan?.limits || (plan.limits.priceInrPaise ?? 0) <= 0) {
    throw Object.assign(new Error('Unknown or free plan'), { code: 'VALIDATION' })
  }

  const amountPaise = Math.trunc(plan.limits.priceInrPaise)
  const grantedPages = Math.trunc(plan.limits.pagesGranted)
  const purchaseKind: 'subscription' | 'page_pack' =
    plan.planType === 'page_pack' ? 'page_pack' : 'subscription'

  // Optional duplicate-click checkout protection: reuse an identical pending order created in the last 2 minutes
  if (opts?.idempotencyKey) {
    const recentCutoff = new Date(Date.now() - 2 * 60_000)
    const existingPending = await db.subscription.findFirst({
      where: {
        organizationId,
        planId: plan.id,
        status: 'pending',
        expectedAmountPaise: amountPaise,
        createdAt: { gte: recentCutoff },
      },
      orderBy: { createdAt: 'desc' },
    })
    if (existingPending && existingPending.razorpayOrderId) {
      return {
        subscription_id: existingPending.id,
        order_id: existingPending.razorpayOrderId,
        amount_paise: existingPending.expectedAmountPaise,
        currency: existingPending.expectedCurrency,
        plan_code: plan.code,
        plan_name: plan.name,
        purchase_kind: existingPending.purchaseKind,
        pages_granted: existingPending.grantedPages,
        key_id: razorpayConfigured() ? (process.env.RAZORPAY_KEY_ID ?? null) : null,
        test_mode: isLocalTestBillingAllowed(),
        reused_pending_order: true,
      }
    }
  }

  const receipt = `nx_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`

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
        amount: amountPaise,
        currency: 'INR',
        receipt,
        notes: {
          organization_id: organizationId,
          plan_code: plan.code,
          purchase_kind: purchaseKind,
        },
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
    razorpayOrderId = `order_test_${randomBytes(8).toString('hex')}`
    keyId = null
  }

  const periodDays = plan.billingPeriodDays ?? (purchaseKind === 'subscription' ? 30 : null)
  const periodEnd = periodDays != null ? new Date(Date.now() + periodDays * 86400_000) : null

  const sub = await db.subscription.create({
    data: {
      organizationId,
      planId: plan.id,
      purchaseKind,
      status: 'pending',
      expectedAmountPaise: amountPaise,
      expectedCurrency: 'INR',
      grantedPages,
      razorpayOrderId,
      currentPeriodStart: null,
      currentPeriodEnd: periodEnd,
      pagesRemainingMonth: 0,
    },
  })

  await db.auditLog.create({
    data: {
      organizationId,
      actorType: 'user',
      action: 'billing.checkout_created',
      resourceType: 'subscription',
      resourceId: sub.id,
      metadataJson: JSON.stringify({
        orderId: razorpayOrderId,
        planCode: plan.code,
        purchaseKind,
        expectedAmountPaise: amountPaise,
        currency: 'INR',
        grantedPages,
      }),
    },
  })

  return {
    subscription_id: sub.id,
    order_id: razorpayOrderId,
    amount_paise: amountPaise,
    currency: 'INR',
    plan_code: plan.code,
    plan_name: plan.name,
    purchase_kind: purchaseKind,
    pages_granted: grantedPages,
    key_id: keyId,
    test_mode: isLocalTestBillingAllowed(),
  }
}

export function verifyCheckoutSignature(
  orderId: string,
  paymentId: string,
  signature: string,
): boolean {
  const secret = process.env.RAZORPAY_KEY_SECRET
  if (!secret || !orderId || !paymentId || !signature) return false
  const cleanSig = signature.trim()
  if (!/^[0-9a-f]{64}$/i.test(cleanSig)) return false
  const payload = `${orderId}|${paymentId}`
  const expected = createHmac('sha256', secret).update(payload, 'utf8').digest('hex')
  try {
    return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(cleanSig, 'hex'))
  } catch {
    return false
  }
}

export function verifyRazorpayWebhookSignature(rawBody: string, signature: string | null): boolean {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET
  if (!secret || !signature) return false
  const cleanSig = signature.trim()
  if (!/^[0-9a-f]{64}$/i.test(cleanSig)) return false
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')
  try {
    return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(cleanSig, 'hex'))
  } catch {
    return false
  }
}

/**
 * Fulfill a pending order (`Subscription` or `page_pack`) atomically with entitlement creation (`CreditLot`).
 *
 * Preserves ALL Phase A Razorpay security invariants AND ensures:
 * - New purchases NEVER overwrite or orphan remaining pages from prior active subscriptions or page packs.
 * - Duplicate/out-of-order confirmations or webhooks return `alreadyProcessed: true` safely.
 */
export async function activateSubscription(opts: {
  orderId: string
  organizationId?: string
  paymentId?: string | null
  signature?: string | null
  fromWebhook?: boolean
  verifiedAmountPaise?: number | null
  verifiedCurrency?: string | null
}) {
  if (!opts.orderId || typeof opts.orderId !== 'string') {
    throw Object.assign(new Error('order_id required'), { code: 'VALIDATION' })
  }

  if (opts.fromWebhook) {
    if (!opts.paymentId || typeof opts.paymentId !== 'string') {
      throw Object.assign(new Error('payment_id required for webhook activation'), {
        code: 'VALIDATION',
      })
    }
  } else {
    if (razorpayConfigured()) {
      if (!opts.paymentId || !opts.signature) {
        throw Object.assign(new Error('payment_id and signature required'), { code: 'VALIDATION' })
      }
      if (!verifyCheckoutSignature(opts.orderId, opts.paymentId, opts.signature)) {
        throw Object.assign(new Error('Invalid payment signature'), { code: 'UNAUTHORIZED' })
      }
    } else if (!isLocalTestBillingAllowed()) {
      throw Object.assign(new Error('Payment gateway is not configured'), {
        code: 'BILLING_UNAVAILABLE',
      })
    } else if (!opts.orderId.startsWith('order_test_')) {
      throw Object.assign(new Error('Test billing only permits test orders'), {
        code: 'UNAUTHORIZED',
      })
    }
  }

  return db.$transaction(async (tx) => {
    const sub = await tx.subscription.findFirst({
      where: {
        razorpayOrderId: opts.orderId,
        ...(opts.organizationId ? { organizationId: opts.organizationId } : {}),
      },
      include: { plan: { include: { limits: true } } },
    })
    if (!sub) {
      throw Object.assign(new Error('Order not found'), { code: 'NOT_FOUND' })
    }
    if (!sub.plan?.limits) {
      throw Object.assign(new Error('Invalid subscription plan limits'), { code: 'VALIDATION' })
    }

    const expectedPaise =
      sub.expectedAmountPaise > 0 ? sub.expectedAmountPaise : sub.plan.limits.priceInrPaise
    const expectedCurr = (sub.expectedCurrency || 'INR').toUpperCase()

    if (expectedPaise <= 0) {
      throw Object.assign(new Error('Invalid order expected amount'), { code: 'VALIDATION' })
    }

    if (opts.verifiedCurrency != null && opts.verifiedCurrency.toUpperCase() !== expectedCurr) {
      throw Object.assign(new Error('Currency mismatch'), { code: 'CURRENCY_MISMATCH' })
    }
    if (opts.verifiedAmountPaise != null) {
      if (
        !Number.isInteger(opts.verifiedAmountPaise) ||
        opts.verifiedAmountPaise !== expectedPaise
      ) {
        throw Object.assign(new Error('Payment amount mismatch'), { code: 'AMOUNT_MISMATCH' })
      }
    }

    // Out-of-order & duplicate replay safety:
    // If order was already fulfilled (`active`, `superseded`, `canceled`, or `expired` with a recorded paymentId),
    // never reactivate or grant credits a second time!
    const alreadyFulfilledStates = new Set(['active', 'superseded', 'canceled', 'expired'])
    if (
      sub.status === 'active' ||
      (alreadyFulfilledStates.has(sub.status) && Boolean(sub.razorpayPaymentId))
    ) {
      if (
        opts.paymentId &&
        sub.razorpayPaymentId &&
        sub.razorpayPaymentId !== opts.paymentId
      ) {
        throw Object.assign(new Error('Order already fulfilled by another payment'), {
          code: 'PAYMENT_CONFLICT',
        })
      }
      return { subscription: sub, alreadyProcessed: true }
    }

    if (sub.status !== 'pending') {
      throw Object.assign(new Error(`Subscription is ${sub.status}, cannot activate`), {
        code: 'INVALID_STATE',
      })
    }

    if (opts.paymentId) {
      const existingWithPayment = await tx.subscription.findFirst({
        where: {
          razorpayPaymentId: opts.paymentId,
          id: { not: sub.id },
        },
      })
      if (existingWithPayment) {
        throw Object.assign(new Error('Payment already applied to another subscription'), {
          code: 'PAYMENT_REPLAY',
        })
      }
      const existingLotWithPayment = await tx.creditLot.findFirst({
        where: {
          paymentId: opts.paymentId,
          subscriptionId: { not: sub.id },
        },
      })
      if (existingLotWithPayment) {
        throw Object.assign(new Error('Payment already applied to another entitlement'), {
          code: 'PAYMENT_REPLAY',
        })
      }
    }

    // Ensure any pre-Phase-3 active subscription on this org has its CreditLot materialized BEFORE superseding it!
    await expireDueEntitlements(tx, sub.organizationId, new Date())

    const pages = sub.grantedPages > 0 ? sub.grantedPages : (sub.plan.limits.pagesGranted ?? 0)
    const purchaseKind: 'subscription' | 'page_pack' =
      sub.purchaseKind === 'page_pack' || sub.plan.planType === 'page_pack'
        ? 'page_pack'
        : 'subscription'

    const now = new Date()
    const periodDays =
      sub.plan.billingPeriodDays ??
      sub.plan.limits.creditValidityDays ??
      (purchaseKind === 'subscription' ? 30 : null)
    const periodEnd = periodDays != null ? new Date(now.getTime() + periodDays * 86400_000) : null

    const effectivePaymentId = opts.paymentId || `pay_test_${randomBytes(6).toString('hex')}`
    const effectiveSignature =
      opts.signature || (opts.fromWebhook ? 'webhook_verified' : 'test')

    // If activating a recurring subscription (e.g. upgrade/downgrade/new plan), transition older active recurring
    // Subscription rows to `superseded` WITHOUT zeroing or deleting their unexpired CreditLots!
    if (purchaseKind === 'subscription') {
      await tx.subscription.updateMany({
        where: {
          organizationId: sub.organizationId,
          purchaseKind: 'subscription',
          status: 'active',
          id: { not: sub.id },
        },
        data: {
          status: 'superseded',
          cancelReason: `superseded_by_${sub.id}`,
        },
      })
    }

    const updatedCount = await tx.subscription.updateMany({
      where: { id: sub.id, status: 'pending' },
      data: {
        purchaseKind,
        status: 'active',
        expectedAmountPaise: expectedPaise,
        expectedCurrency: expectedCurr,
        grantedPages: pages,
        razorpayPaymentId: effectivePaymentId,
        razorpaySignature: effectiveSignature,
        currentPeriodStart: now,
        currentPeriodEnd: periodEnd,
        pagesRemainingMonth: pages,
      },
    })

    const latest = await tx.subscription.findUnique({
      where: { id: sub.id },
      include: { plan: { include: { limits: true } } },
    })

    if (updatedCount.count === 0) {
      return { subscription: latest!, alreadyProcessed: true }
    }

    const lotType = purchaseKind === 'page_pack' ? 'page_pack' : 'subscription_monthly'
    const { lot } = await grantCreditLot(tx, {
      organizationId: sub.organizationId,
      lotType,
      sourceType: 'subscription_order',
      sourceId: sub.id,
      subscriptionId: sub.id,
      planCode: sub.plan.code,
      orderId: opts.orderId,
      paymentId: effectivePaymentId,
      amountPaidPaise: expectedPaise,
      currency: expectedCurr,
      grantedPages: pages,
      startsAt: now,
      expiresAt: periodEnd,
      metadata: {
        via: opts.fromWebhook ? 'webhook' : 'checkout',
        purchaseKind,
      },
    })

    await tx.auditLog.create({
      data: {
        organizationId: sub.organizationId,
        actorId: null,
        actorType: opts.fromWebhook ? 'webhook' : 'user',
        action:
          purchaseKind === 'page_pack' ? 'billing.page_pack_activated' : 'subscription.activated',
        resourceType: 'subscription',
        resourceId: sub.id,
        metadataJson: JSON.stringify({
          orderId: opts.orderId,
          paymentId: effectivePaymentId,
          planCode: sub.plan.code,
          purchaseKind,
          pagesGranted: pages,
          amountPaidPaise: expectedPaise,
          creditLotId: lot.id,
          via: opts.fromWebhook ? 'webhook' : 'checkout',
        }),
      },
    })

    return { subscription: latest!, creditLot: lot, alreadyProcessed: false }
  })
}

/**
 * Renew an active or expired recurring subscription upon verified renewal payment.
 * Grants a fresh 30-day `subscription_monthly` CreditLot while preserving any prepaid `page_pack` lots.
 */
export async function renewSubscription(opts: {
  subscriptionId: string
  paymentId: string
  amountPaidPaise: number
  currency?: string
  actorId?: string | null
}) {
  if (!opts.paymentId) {
    throw Object.assign(new Error('paymentId required for renewal'), { code: 'VALIDATION' })
  }
  if ((opts.currency ?? 'INR').toUpperCase() !== 'INR') {
    throw Object.assign(new Error('Currency mismatch'), { code: 'CURRENCY_MISMATCH' })
  }

  return db.$transaction(async (tx) => {
    const sub = await tx.subscription.findUnique({
      where: { id: opts.subscriptionId },
      include: { plan: { include: { limits: true } } },
    })
    if (!sub || sub.purchaseKind !== 'subscription') {
      throw Object.assign(new Error('Recurring subscription not found'), { code: 'NOT_FOUND' })
    }

    const expectedPaise =
      sub.expectedAmountPaise > 0 ? sub.expectedAmountPaise : (sub.plan.limits?.priceInrPaise ?? 0)
    if (!Number.isInteger(opts.amountPaidPaise) || opts.amountPaidPaise !== expectedPaise) {
      throw Object.assign(new Error('Renewal payment amount mismatch'), { code: 'AMOUNT_MISMATCH' })
    }

    // Check payment replay across other orders/renewals
    const replayLot = await tx.creditLot.findFirst({
      where: {
        paymentId: opts.paymentId,
        NOT: {
          sourceType: 'subscription_renewal',
          sourceId: `${sub.id}:${opts.paymentId}`,
        },
      },
    })
    if (replayLot) {
      throw Object.assign(new Error('Payment already used for another entitlement'), {
        code: 'PAYMENT_REPLAY',
      })
    }

    const now = new Date()
    await expireDueEntitlements(tx, sub.organizationId, now)

    const existingRenewal = await tx.creditLot.findUnique({
      where: {
        sourceType_sourceId: {
          sourceType: 'subscription_renewal',
          sourceId: `${sub.id}:${opts.paymentId}`,
        },
      },
    })
    if (existingRenewal) {
      return { subscription: sub, creditLot: existingRenewal, alreadyProcessed: true }
    }

    const periodDays = sub.plan.billingPeriodDays ?? 30
    const baseStart =
      sub.currentPeriodEnd && sub.currentPeriodEnd > now ? sub.currentPeriodEnd : now
    const nextEnd = new Date(baseStart.getTime() + periodDays * 86400_000)
    const pages = sub.grantedPages > 0 ? sub.grantedPages : (sub.plan.limits?.pagesGranted ?? 0)

    const { lot } = await grantCreditLot(tx, {
      organizationId: sub.organizationId,
      lotType: 'subscription_monthly',
      sourceType: 'subscription_renewal',
      sourceId: `${sub.id}:${opts.paymentId}`,
      subscriptionId: sub.id,
      planCode: sub.plan.code,
      paymentId: opts.paymentId,
      amountPaidPaise: expectedPaise,
      currency: 'INR',
      grantedPages: pages,
      startsAt: now,
      expiresAt: nextEnd,
    })

    await tx.subscription.update({
      where: { id: sub.id },
      data: {
        status: 'active',
        currentPeriodStart: now,
        currentPeriodEnd: nextEnd,
      },
    })
    await syncLinkedSubscriptionBalance(tx, sub.id)

    await tx.auditLog.create({
      data: {
        organizationId: sub.organizationId,
        actorId: opts.actorId ?? null,
        actorType: opts.actorId ? 'user' : 'webhook',
        action: 'subscription.renewed',
        resourceType: 'subscription',
        resourceId: sub.id,
        metadataJson: JSON.stringify({
          paymentId: opts.paymentId,
          pagesGranted: pages,
          amountPaidPaise: expectedPaise,
          periodEnd: nextEnd.toISOString(),
          creditLotId: lot.id,
        }),
      },
    })

    const updatedSub = await tx.subscription.findUnique({
      where: { id: sub.id },
      include: { plan: { include: { limits: true } } },
    })
    return { subscription: updatedSub!, creditLot: lot, alreadyProcessed: false }
  })
}

/**
 * Mark a subscription renewal attempt as failed (`past_due`) without granting any unpaid credits
 * and without touching existing prepaid `page_pack` CreditLots.
 */
export async function markSubscriptionRenewalFailed(opts: {
  subscriptionId: string
  reason?: string
}) {
  return db.$transaction(async (tx) => {
    const sub = await tx.subscription.findUnique({ where: { id: opts.subscriptionId } })
    if (!sub) {
      throw Object.assign(new Error('Subscription not found'), { code: 'NOT_FOUND' })
    }
    await expireDueEntitlements(tx, sub.organizationId, new Date())

    const updated = await tx.subscription.update({
      where: { id: sub.id },
      data: { status: 'past_due' },
    })

    await tx.auditLog.create({
      data: {
        organizationId: sub.organizationId,
        actorType: 'webhook',
        action: 'subscription.renewal_failed',
        resourceType: 'subscription',
        resourceId: sub.id,
        metadataJson: JSON.stringify({ reason: opts.reason ?? 'payment_failed' }),
      },
    })

    return updated
  })
}

/**
 * Cancel a recurring subscription.
 *
 * Commercial policy:
 * - Default (`revokeRemainingCredits: false`): Stops renewal (`status = 'canceled'`, `canceledAt = now`),
 *   keeps already-paid monthly credits usable until `currentPeriodEnd`, and NEVER touches `page_pack` credits.
 * - Immediate revoke (`revokeRemainingCredits: true`, e.g. full payment refund): Revokes remaining monthly
 *   subscription credits and records a compensating `entitlement_revoked` UsageLedger entry, while still
 *   preserving unrelated `page_pack` CreditLots.
 */
export async function cancelSubscription(opts: {
  subscriptionId: string
  organizationId: string
  reason?: string
  revokeRemainingCredits?: boolean
  actorId?: string | null
}) {
  return db.$transaction(async (tx) => {
    const sub = await tx.subscription.findFirst({
      where: { id: opts.subscriptionId, organizationId: opts.organizationId },
      include: { plan: true },
    })
    if (!sub) {
      throw Object.assign(new Error('Subscription not found'), {
        code: 'NOT_FOUND',
        statusCode: 404,
      })
    }
    if (sub.status === 'canceled') {
      return { subscription: sub, alreadyCanceled: true, revokedPages: 0 }
    }

    const now = new Date()
    let revokedPages = 0

    if (opts.revokeRemainingCredits) {
      const subLots = await tx.creditLot.findMany({
        where: {
          subscriptionId: sub.id,
          lotType: 'subscription_monthly',
          status: 'active',
        },
      })
      for (const lot of subLots) {
        const unused = Math.max(0, lot.remainingPages)
        await tx.creditLot.update({
          where: { id: lot.id },
          data: { status: 'revoked', remainingPages: 0 },
        })
        if (unused > 0) {
          revokedPages += unused
          await appendLedgerEntry(tx, {
            idempotencyKey: `revoke:lot:${lot.id}`,
            eventType: 'entitlement_revoked',
            organizationId: sub.organizationId,
            pagesDelta: -unused,
            billablePages: 0,
            fundingSource: lot.lotType,
            planCode: lot.planCode,
            creditLotId: lot.id,
            subscriptionId: sub.id,
            paymentId: lot.paymentId,
          })
        }
      }
    }

    const updated = await tx.subscription.update({
      where: { id: sub.id },
      data: {
        status: 'canceled',
        canceledAt: now,
        cancelReason: opts.reason ?? 'user_canceled',
        ...(opts.revokeRemainingCredits ? { pagesRemainingMonth: 0 } : {}),
      },
      include: { plan: true },
    })

    await tx.auditLog.create({
      data: {
        organizationId: sub.organizationId,
        actorId: opts.actorId ?? null,
        actorType: opts.actorId ? 'user' : 'webhook',
        action: 'subscription.canceled',
        resourceType: 'subscription',
        resourceId: sub.id,
        metadataJson: JSON.stringify({
          reason: opts.reason ?? 'user_canceled',
          revokedPages,
        }),
      },
    })

    return { subscription: updated, alreadyCanceled: false, revokedPages }
  })
}

/**
 * Concurrency-safe direct page deduction across active CreditLots (kept for direct callers).
 * Prefer `reserveQuotaForJob` + `commitQuotaReservation` for job lifecycles.
 */
export async function consumePages(
  organizationId: string,
  pages: number,
  idempotencyKey?: string,
) {
  const required = Math.max(1, Math.floor(pages))
  const idem = idempotencyKey || `direct_consume:${organizationId}:${randomBytes(8).toString('hex')}`

  return db.$transaction(async (tx) => {
    const existingLedger = await tx.usageLedger.findUnique({ where: { idempotencyKey: idem } })
    if (existingLedger) {
      return { alreadyConsumed: true, pagesConsumed: existingLedger.billablePages }
    }

    await tx.$queryRaw`SELECT id FROM "CreditLot" WHERE "organizationId" = ${organizationId} AND status = 'active' FOR UPDATE`
    const now = new Date()
    await expireDueEntitlements(tx, organizationId, now)

    const rawLots = await tx.creditLot.findMany({
      where: {
        organizationId,
        status: 'active',
        remainingPages: { gt: 0 },
        startsAt: { lte: now },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
    })
    const lots = sortSpendableCreditLots(rawLots)
    const avail = lots.reduce((s, l) => s + l.remainingPages, 0)
    if (avail < required) {
      throw Object.assign(
        new Error(`Insufficient page credits: ${required} required, ${avail} available.`),
        { code: 'INSUFFICIENT_QUOTA', statusCode: 402 },
      )
    }

    let rem = required
    const touchedSubIds = new Set<string>()
    for (const lot of lots) {
      if (rem <= 0) break
      const take = Math.min(lot.remainingPages, rem)
      if (take <= 0) continue
      const upd = await tx.creditLot.updateMany({
        where: { id: lot.id, status: 'active', remainingPages: { gte: take } },
        data: {
          remainingPages: { decrement: take },
          consumedPages: { increment: take },
        },
      })
      if (upd.count !== 1) {
        throw Object.assign(new Error('Concurrent credit conflict'), {
          code: 'INSUFFICIENT_QUOTA',
          statusCode: 402,
        })
      }
      if (lot.subscriptionId) touchedSubIds.add(lot.subscriptionId)
      rem -= take
    }

    for (const subId of touchedSubIds) {
      await syncLinkedSubscriptionBalance(tx, subId)
    }

    await appendLedgerEntry(tx, {
      idempotencyKey: idem,
      eventType: 'quota_consumed',
      organizationId,
      pagesDelta: -required,
      billablePages: required,
      fundingSource: lots[0].lotType,
      planCode: lots[0].planCode,
      creditLotId: lots[0].id,
      subscriptionId: lots[0].subscriptionId,
      paymentId: lots[0].paymentId,
    })

    return { alreadyConsumed: false, pagesConsumed: required }
  })
}

export interface RazorpayWebhookPayload {
  event?: string
  payload?: {
    payment?: {
      entity?: {
        id?: string
        order_id?: string
        amount?: number
        currency?: string
        status?: string
        error_code?: string
        error_description?: string
        notes?: Record<string, string>
      }
    }
    order?: {
      entity?: {
        id?: string
        amount?: number
        amount_paid?: number
        currency?: string
        status?: string
        notes?: Record<string, string>
      }
    }
    refund?: {
      entity?: {
        id?: string
        payment_id?: string
        amount?: number
        currency?: string
        status?: string
      }
    }
  }
}

export function deriveProviderEventId(
  headerEventId: string | null | undefined,
  rawBody: string,
  payload: RazorpayWebhookPayload,
): string {
  if (headerEventId && headerEventId.trim()) {
    return `rzp_evt:${headerEventId.trim().slice(0, 128)}`
  }
  const eventType = payload.event || 'unknown'
  const payId = payload.payload?.payment?.entity?.id || ''
  const orderId =
    payload.payload?.payment?.entity?.order_id || payload.payload?.order?.entity?.id || ''
  const refundId = payload.payload?.refund?.entity?.id || ''
  const bodyDigest = createHash('sha256').update(rawBody, 'utf8').digest('hex').slice(0, 24)
  return `rzp_derived:${eventType}:${orderId}:${payId}:${refundId}:${bodyDigest}`
}

/**
 * Durable PaymentEvent inbox processor for verified Razorpay webhooks.
 *
 * - Deduplicates repeated webhook deliveries via `PaymentEvent.providerEventId @unique`.
 * - Tracks `attempts` and `failed` status so transient DB errors can be safely retried by Razorpay.
 * - Protects against out-of-order events (`payment.failed` arriving after `payment.captured` never deactivates an active order).
 */
export async function processVerifiedRazorpayWebhook(opts: {
  rawBody: string
  headerEventId?: string | null
  payload: RazorpayWebhookPayload
}) {
  const { payload, rawBody } = opts
  const eventType = String(payload.event || 'unknown')
  const payloadHash = createHash('sha256').update(rawBody, 'utf8').digest('hex')
  const providerEventId = deriveProviderEventId(opts.headerEventId, rawBody, payload)

  const paymentEntity = payload.payload?.payment?.entity
  const orderEntity = payload.payload?.order?.entity
  const refundEntity = payload.payload?.refund?.entity
  const orderId = paymentEntity?.order_id || orderEntity?.id || null
  const paymentId = paymentEntity?.id || refundEntity?.payment_id || null
  const amountPaise =
    paymentEntity?.amount ??
    orderEntity?.amount_paid ??
    orderEntity?.amount ??
    refundEntity?.amount ??
    null
  const currency = paymentEntity?.currency ?? orderEntity?.currency ?? refundEntity?.currency ?? null
  const orgHint =
    paymentEntity?.notes?.organization_id ?? orderEntity?.notes?.organization_id ?? null

  // Step 1: Check or claim inbox record
  const existingEvent = await db.paymentEvent.findUnique({
    where: { providerEventId },
  })
  if (existingEvent) {
    if (existingEvent.status === 'processed' || existingEvent.status === 'ignored') {
      return {
        ok: true,
        alreadyProcessed: true,
        ignored: existingEvent.status === 'ignored',
        eventId: existingEvent.id,
      }
    }
    await db.paymentEvent.update({
      where: { id: existingEvent.id },
      data: {
        status: 'processing',
        attempts: { increment: 1 },
        failureCode: null,
        failureReason: null,
      },
    })
  } else {
    try {
      await db.paymentEvent.create({
        data: {
          provider: 'razorpay',
          providerEventId,
          eventType,
          organizationId: orgHint,
          razorpayOrderId: orderId,
          razorpayPaymentId: paymentId,
          amountPaise: typeof amountPaise === 'number' ? Math.trunc(amountPaise) : null,
          currency: currency ?? null,
          status: 'processing',
          attempts: 1,
          payloadHash,
        },
      })
    } catch (err) {
      if ((err as { code?: string })?.code === 'P2002') {
        const raced = await db.paymentEvent.findUnique({ where: { providerEventId } })
        if (raced && (raced.status === 'processed' || raced.status === 'ignored')) {
          return { ok: true, alreadyProcessed: true, ignored: raced.status === 'ignored' }
        }
      } else {
        throw err
      }
    }
  }

  try {
    // Handle `payment.failed`: never downgrade an already-fulfilled active order (out-of-order protection!)
    if (eventType === 'payment.failed') {
      if (orderId) {
        await db.$transaction(async (tx) => {
          const sub = await tx.subscription.findFirst({ where: { razorpayOrderId: orderId } })
          if (sub && sub.status === 'pending') {
            await tx.subscription.updateMany({
              where: { id: sub.id, status: 'pending' },
              data: { status: 'failed' },
            })
            await tx.auditLog.create({
              data: {
                organizationId: sub.organizationId,
                actorType: 'webhook',
                action: 'billing.payment_failed',
                resourceType: 'subscription',
                resourceId: sub.id,
                metadataJson: JSON.stringify({
                  orderId,
                  paymentId,
                  errorCode: paymentEntity?.error_code ?? null,
                }),
              },
            })
          }
          await tx.paymentEvent.update({
            where: { providerEventId },
            data: {
              status: 'processed',
              subscriptionId: sub?.id ?? null,
              organizationId: sub?.organizationId ?? orgHint,
              processedAt: new Date(),
            },
          })
        })
      } else {
        await db.paymentEvent.update({
          where: { providerEventId },
          data: { status: 'ignored', processedAt: new Date() },
        })
      }
      return { ok: true, alreadyProcessed: false, failedPaymentRecorded: true }
    }

    // Handle `refund.processed`: revoke remaining credits on refunded order if applicable
    if (eventType === 'refund.processed' && paymentId) {
      const targetSub = await db.subscription.findFirst({
        where: { razorpayPaymentId: paymentId },
      })
      if (targetSub) {
        await cancelSubscription({
          subscriptionId: targetSub.id,
          organizationId: targetSub.organizationId,
          reason: `razorpay_refund:${refundEntity?.id || 'full'}`,
          revokeRemainingCredits: true,
        })
        await db.paymentEvent.update({
          where: { providerEventId },
          data: {
            status: 'processed',
            subscriptionId: targetSub.id,
            organizationId: targetSub.organizationId,
            processedAt: new Date(),
          },
        })
        return { ok: true, alreadyProcessed: false, refundProcessed: true }
      }
      await db.paymentEvent.update({
        where: { providerEventId },
        data: { status: 'ignored', processedAt: new Date() },
      })
      return { ok: true, ignored: true, alreadyProcessed: false }
    }

    // Ignore non-fulfillment informational events safely
    if (eventType !== 'payment.captured' && eventType !== 'order.paid') {
      await db.paymentEvent.update({
        where: { providerEventId },
        data: { status: 'ignored', processedAt: new Date() },
      })
      return { ok: true, ignored: true, alreadyProcessed: false }
    }

    if (!orderId || !paymentId) {
      throw Object.assign(new Error('Missing order_id or payment id in webhook payload'), {
        code: 'VALIDATION',
      })
    }

    if (
      paymentEntity?.order_id &&
      orderEntity?.id &&
      paymentEntity.order_id !== orderEntity.id
    ) {
      throw Object.assign(new Error('Payment order_id does not match order entity id'), {
        code: 'ORDER_MISMATCH',
      })
    }

    if (
      (eventType === 'payment.captured' && paymentEntity?.status && paymentEntity.status !== 'captured') ||
      (eventType === 'order.paid' && orderEntity?.status && orderEntity.status !== 'paid')
    ) {
      await db.paymentEvent.update({
        where: { providerEventId },
        data: { status: 'ignored', processedAt: new Date() },
      })
      return { ok: true, ignored: true, alreadyProcessed: false }
    }

    if (amountPaise == null || !currency) {
      throw Object.assign(new Error('Payment amount and currency required'), {
        code: 'VALIDATION',
      })
    }

    const result = await activateSubscription({
      orderId,
      organizationId: orgHint || undefined,
      paymentId,
      fromWebhook: true,
      verifiedAmountPaise: amountPaise,
      verifiedCurrency: currency,
    })

    await db.paymentEvent.update({
      where: { providerEventId },
      data: {
        status: 'processed',
        subscriptionId: result.subscription.id,
        organizationId: result.subscription.organizationId,
        processedAt: new Date(),
      },
    })

    return {
      ok: true,
      alreadyProcessed: result.alreadyProcessed,
      ignored: false,
    }
  } catch (err) {
    const typed = err as Error & { code?: string }
    const code = typed?.code || 'INTERNAL'

    if (code === 'NOT_FOUND') {
      await db.paymentEvent
        .update({
          where: { providerEventId },
          data: {
            status: 'ignored',
            failureCode: 'NOT_FOUND',
            failureReason: 'Order does not belong to this environment/tenant',
            processedAt: new Date(),
          },
        })
        .catch(() => {})
      return { ok: true, ignored: true, alreadyProcessed: false }
    }

    // Record failure in PaymentEvent inbox (without marking processed!) so retries can re-run cleanly
    await db.paymentEvent
      .update({
        where: { providerEventId },
        data: {
          status: 'failed',
          failureCode: code,
          failureReason: code === 'INTERNAL' ? 'Fulfillment transaction failed' : typed.message.slice(0, 200),
        },
      })
      .catch(() => {})

    throw err
  }
}
