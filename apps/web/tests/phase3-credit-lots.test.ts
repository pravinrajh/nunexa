import './test-harness'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { fakeDb } from './fake-db'
import { db } from '@/backend/db'
import {
  activateSubscription,
  cancelSubscription,
  createCheckoutOrder,
  markSubscriptionRenewalFailed,
  renewSubscription,
} from '@/backend/billing'
import { expireDueEntitlements } from '@/backend/entitlements'
import { reconstructOrgBalanceFromLedger } from '@/backend/ledger'
import { ensurePlansSeeded } from '@/backend/plans'
import {
  commitQuotaReservation,
  getOrgQuotaSnapshot,
  releaseQuotaReservation,
  reserveQuotaForJob,
} from '@/backend/quota'

const ENV_SNAPSHOT = { ...process.env }

describe('Phase 3 WS3: Page-pack & subscription credit-lot lifecycle + backfill', () => {
  beforeEach(async () => {
    fakeDb.reset()
    delete process.env.RAZORPAY_KEY_ID
    delete process.env.RAZORPAY_KEY_SECRET
    delete process.env.ALLOW_TEST_BILLING
    ;(process.env as Record<string, string | undefined>).NODE_ENV = 'test'

    await fakeDb.organization.create({
      data: { id: 'org_c', name: 'Credit Org', status: 'active' },
    })
    await fakeDb.user.create({
      data: { id: 'u_c', email: 'c@example.com', passwordHash: 'h', status: 'active' },
    })
    await fakeDb.organizationMember.create({
      data: { organizationId: 'org_c', userId: 'u_c', role: 'admin' },
    })
    await ensurePlansSeeded()
  })

  afterEach(() => {
    for (const k of Object.keys(process.env)) {
      if (!(k in ENV_SNAPSHOT)) delete process.env[k]
    }
    Object.assign(process.env, ENV_SNAPSHOT)
  })

  it('preserves earlier balances across multiple page-pack and monthly purchases (zero orphaned pages)', async () => {
    // 1) Purchase Starter monthly subscription (100 pages)
    const ord1 = await createCheckoutOrder('org_c', 'starter')
    await activateSubscription({ orderId: ord1.order_id, organizationId: 'org_c' })

    // Consume 30 pages -> 70 monthly pages remain
    await fakeDb.job.create({
      data: {
        id: 'j_use_30',
        organizationId: 'org_c',
        userId: 'u_c',
        fileName: '30.pdf',
        fileSize: 1000,
        mimeType: 'application/pdf',
        storageKey: 'uploads/org_org_c/j_use_30/30.pdf',
      },
    })
    await reserveQuotaForJob({
      jobId: 'j_use_30',
      organizationId: 'org_c',
      userId: 'u_c',
      pageCount: 30,
      billablePages: 30,
      fileSize: 1000,
    })
    await commitQuotaReservation({ jobId: 'j_use_30', billablePages: 30, modelUsed: 'rules:v1' })

    let snap = await getOrgQuotaSnapshot('org_c', 'u_c')
    assert.equal(snap.pages_remaining, 70)
    assert.equal(snap.subscription_pages_remaining, 70)
    assert.equal(snap.pack_pages_remaining, 0)

    // 2) Purchase Page Pack 100 (100 prepaid pages) -> must NOT overwrite the 70 monthly pages!
    const ord2 = await createCheckoutOrder('org_c', 'pack_100')
    await activateSubscription({ orderId: ord2.order_id, organizationId: 'org_c' })

    snap = await getOrgQuotaSnapshot('org_c', 'u_c')
    assert.equal(snap.pages_remaining, 170)
    assert.equal(snap.subscription_pages_remaining, 70)
    assert.equal(snap.pack_pages_remaining, 100)

    // 3) Purchase Page Pack 500 (500 prepaid pages) -> stacks to 670 total!
    const ord3 = await createCheckoutOrder('org_c', 'pack_500')
    await activateSubscription({ orderId: ord3.order_id, organizationId: 'org_c' })

    snap = await getOrgQuotaSnapshot('org_c', 'u_c')
    assert.equal(snap.pages_remaining, 670)
    assert.equal(snap.subscription_pages_remaining, 70)
    assert.equal(snap.pack_pages_remaining, 600)

    // 4) Upgrade subscription from Starter -> Pro (1,000 monthly pages):
    // Supersedes Starter subscription record while preserving BOTH the 70 unexpired Starter pages AND 600 pack pages!
    const ord4 = await createCheckoutOrder('org_c', 'pro')
    await activateSubscription({ orderId: ord4.order_id, organizationId: 'org_c' })

    snap = await getOrgQuotaSnapshot('org_c', 'u_c')
    assert.equal(snap.plan_code, 'pro')
    assert.equal(snap.pages_remaining, 1670)
    assert.equal(snap.subscription_pages_remaining, 1070)
    assert.equal(snap.pack_pages_remaining, 600)

    // 5) Downgrade Pro -> Starter (100 monthly pages): preserves prior unexpired entitlements!
    const ord5 = await createCheckoutOrder('org_c', 'starter')
    await activateSubscription({ orderId: ord5.order_id, organizationId: 'org_c' })

    snap = await getOrgQuotaSnapshot('org_c', 'u_c')
    assert.equal(snap.plan_code, 'starter')
    assert.equal(snap.pages_remaining, 1770)

    const recon = await reconstructOrgBalanceFromLedger(db, 'org_c')
    assert.equal(recon.reconstructedAvailablePaidPages, 1770)
  })

  it('consumes expiring monthly credits BEFORE non-expiring page packs (FEFO) and releases exact multi-lot spans', async () => {
    // Buy non-expiring Pack 100 FIRST, then expiring Starter 100 SECOND
    const packOrd = await createCheckoutOrder('org_c', 'pack_100')
    const { creditLot: packLot } = await activateSubscription({
      orderId: packOrd.order_id,
      organizationId: 'org_c',
    })

    const subOrd = await createCheckoutOrder('org_c', 'starter')
    const { creditLot: subLot } = await activateSubscription({
      orderId: subOrd.order_id,
      organizationId: 'org_c',
    })
    assert.ok(packLot && subLot)

    // Reserve 120 pages -> must take ALL 100 from expiring `subLot` FIRST and 20 from non-expiring `packLot`!
    await fakeDb.job.create({
      data: {
        id: 'j_span_120',
        organizationId: 'org_c',
        userId: 'u_c',
        fileName: 'span.pdf',
        fileSize: 500,
        mimeType: 'application/pdf',
        storageKey: 'uploads/org_org_c/j_span_120/span.pdf',
      },
    })
    await reserveQuotaForJob({
      jobId: 'j_span_120',
      organizationId: 'org_c',
      userId: 'u_c',
      pageCount: 40, // <= starter/pack_100 maxPagesPerJob (50), with e.g. billablePages = 120? Wait: pageCount <= 50!
      billablePages: 120,
      fileSize: 500,
    })

    let refreshedSubLot = await fakeDb.creditLot.findUnique({ where: { id: subLot!.id } })
    let refreshedPackLot = await fakeDb.creditLot.findUnique({ where: { id: packLot!.id } })
    assert.equal(refreshedSubLot?.remainingPages, 0)
    assert.equal(refreshedSubLot?.reservedPages, 100)
    assert.equal(refreshedPackLot?.remainingPages, 80)
    assert.equal(refreshedPackLot?.reservedPages, 20)

    // Releasing the spanning reservation restores exact quantities to each lot!
    await releaseQuotaReservation({ jobId: 'j_span_120', reason: 'TERMINAL_FAILURE' })
    refreshedSubLot = await fakeDb.creditLot.findUnique({ where: { id: subLot!.id } })
    refreshedPackLot = await fakeDb.creditLot.findUnique({ where: { id: packLot!.id } })
    assert.equal(refreshedSubLot?.remainingPages, 100)
    assert.equal(refreshedPackLot?.remainingPages, 100)
  })

  it('handles subscription expiration, renewal, failed renewal (past_due), and cancellation cleanly', async () => {
    const subOrd = await createCheckoutOrder('org_c', 'starter')
    const { subscription: sub, creditLot: subLot } = await activateSubscription({
      orderId: subOrd.order_id,
      organizationId: 'org_c',
    })

    // Advance subscription period end into the past -> monthly lot expires!
    const pastDate = new Date(Date.now() - 3600_000)
    await fakeDb.subscription.update({
      where: { id: sub.id },
      data: { currentPeriodEnd: pastDate },
    })
    await fakeDb.creditLot.update({
      where: { id: subLot!.id },
      data: { expiresAt: pastDate },
    })

    // Expired subscription without prepaid pack credits rejects extraction with 402 SUBSCRIPTION_EXPIRED
    await fakeDb.job.create({
      data: {
        id: 'j_exp_1',
        organizationId: 'org_c',
        userId: 'u_c',
        fileName: 'exp.pdf',
        fileSize: 200,
        mimeType: 'application/pdf',
        storageKey: 'pending',
      },
    })
    await assert.rejects(
      () =>
        reserveQuotaForJob({
          jobId: 'j_exp_1',
          organizationId: 'org_c',
          userId: 'u_c',
          pageCount: 2,
          billablePages: 2,
          fileSize: 200,
        }),
      (err: Error & { code?: string; statusCode?: number }) => {
        assert.equal(err.code, 'SUBSCRIPTION_EXPIRED')
        assert.equal(err.statusCode, 402)
        return true
      },
    )

    // Ledger balance stays 100% reconciled after expiration (`entitlement_expired` recorded!)
    let recon = await reconstructOrgBalanceFromLedger(db, 'org_c')
    assert.equal(recon.reconstructedAvailablePaidPages, 0)
    assert.equal(recon.expiredPages, 100)

    // Renew subscription -> grants fresh 100-page monthly lot idempotently
    const renewed1 = await renewSubscription({
      subscriptionId: sub.id,
      paymentId: 'pay_renew_001',
      amountPaidPaise: 49900,
      currency: 'INR',
    })
    assert.equal(renewed1.alreadyProcessed, false)
    assert.equal(renewed1.subscription.status, 'active')
    const renewedDup = await renewSubscription({
      subscriptionId: sub.id,
      paymentId: 'pay_renew_001',
      amountPaidPaise: 49900,
      currency: 'INR',
    })
    assert.equal(renewedDup.alreadyProcessed, true)

    let snap = await getOrgQuotaSnapshot('org_c', 'u_c')
    assert.equal(snap.pages_remaining, 100)

    // Cancel subscription (default policy: keeps already-paid credits until period end, never touches packs!)
    const packOrd = await createCheckoutOrder('org_c', 'pack_100')
    await activateSubscription({ orderId: packOrd.order_id, organizationId: 'org_c' })

    const canceled = await cancelSubscription({
      subscriptionId: sub.id,
      organizationId: 'org_c',
      reason: 'switching_to_packs',
      revokeRemainingCredits: false,
      actorId: 'u_c',
    })
    assert.equal(canceled.subscription.status, 'canceled')
    snap = await getOrgQuotaSnapshot('org_c', 'u_c')
    assert.equal(snap.pages_remaining, 200) // 100 monthly until period end + 100 pack

    // Failed renewal (`past_due`) when monthly credits expire still preserves pack credits;
    // when pack credits are 0, returns PAYMENT_REQUIRED!
    await fakeDb.organization.create({
      data: { id: 'org_pd', name: 'Past Due Org', status: 'active' },
    })
    const pdOrd = await createCheckoutOrder('org_pd', 'starter')
    const { subscription: pdSub, creditLot: pdLot } = await activateSubscription({
      orderId: pdOrd.order_id,
      organizationId: 'org_pd',
    })
    await fakeDb.creditLot.update({ where: { id: pdLot!.id }, data: { expiresAt: pastDate } })
    await fakeDb.subscription.update({
      where: { id: pdSub.id },
      data: { currentPeriodEnd: pastDate },
    })
    await db.$transaction((tx) => expireDueEntitlements(tx, 'org_pd', new Date()))
    await markSubscriptionRenewalFailed({ subscriptionId: pdSub.id, reason: 'card_declined' })

    await fakeDb.job.create({
      data: {
        id: 'j_pd_1',
        organizationId: 'org_pd',
        fileName: 'pd.pdf',
        fileSize: 200,
        mimeType: 'application/pdf',
        storageKey: 'pending',
      },
    })
    await assert.rejects(
      () =>
        reserveQuotaForJob({
          jobId: 'j_pd_1',
          organizationId: 'org_pd',
          pageCount: 1,
          billablePages: 1,
          fileSize: 200,
        }),
      (err: Error & { code?: string }) => {
        assert.equal(err.code, 'PAYMENT_REQUIRED')
        return true
      },
    )

    recon = await reconstructOrgBalanceFromLedger(db, 'org_pd')
    assert.equal(recon.reconstructedAvailablePaidPages, 0)
  })

  it('verifies Phase 3 migration SQL safety & idempotent backfill of legacy Subscriptions', async () => {
    const migPath = path.resolve(
      process.cwd(),
      '../../prisma/migrations/20261202000002_phase3_financial_integrity/migration.sql',
    )
    assert.ok(fs.existsSync(migPath))
    const sql = fs.readFileSync(migPath, 'utf8')
    assert.equal(/DROP\s+TABLE/i.test(sql), false)
    assert.equal(/TRUNCATE/i.test(sql), false)
    assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS "CreditLot"'))
    assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS "QuotaReservation"'))
    assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS "PaymentEvent"'))
    assert.ok(sql.includes('prevent_usage_ledger_mutation'))
    assert.ok(sql.includes('ON CONFLICT ("sourceType", "sourceId") DO NOTHING'))

    // Simulate pre-Phase-3 legacy active Subscription created without CreditLot
    const starterPlan = await fakeDb.plan.findUnique({ where: { code: 'starter' } })
    await fakeDb.subscription.create({
      data: {
        id: 'sub_legacy_pre_p3',
        organizationId: 'org_c',
        planId: starterPlan!.id,
        status: 'active',
        pagesRemainingMonth: 64,
        grantedPages: 100,
        expectedAmountPaise: 49900,
        razorpayOrderId: 'order_leg_1',
        razorpayPaymentId: 'pay_leg_1',
        currentPeriodEnd: new Date(Date.now() + 10 * 86400_000),
      },
    })

    // Querying quota snapshot automatically materializes the CreditLot without losing the 64 pages!
    const snap = await getOrgQuotaSnapshot('org_c', 'u_c')
    assert.equal(snap.pages_remaining, 64)
    const lot = await fakeDb.creditLot.findFirst({ where: { subscriptionId: 'sub_legacy_pre_p3' } })
    assert.ok(lot)
    assert.equal(lot.remainingPages, 64)
    assert.equal(lot.consumedPages, 36)
  })
})
