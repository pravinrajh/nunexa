import './test-harness'
import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { fakeDb } from './fake-db'
import { db } from '@/backend/db'
import { ensurePlansSeeded } from '@/backend/plans'
import { grantCreditLot } from '@/backend/entitlements'
import { reserveQuotaForJob } from '@/backend/quota'
import { runFinancialReconciliation } from '@/backend/reconciliation'

describe('Phase 3 WS9: Read-only & audited repair Financial Reconciliation', () => {
  beforeEach(async () => {
    fakeDb.reset()
    await fakeDb.organization.create({
      data: { id: 'org_rec', name: 'Reconcile Org', status: 'active' },
    })
    await fakeDb.user.create({
      data: { id: 'u_rec', email: 'rec@example.com', passwordHash: 'h', status: 'active' },
    })
    await fakeDb.organizationMember.create({
      data: { organizationId: 'org_rec', userId: 'u_rec', role: 'admin' },
    })
    await ensurePlansSeeded()
  })

  it('detects financial anomalies without modifying data in read-only mode, and repairs safely with explicit audit trail', async () => {
    const starterPlan = await fakeDb.plan.findUnique({ where: { code: 'starter' } })
    assert.ok(starterPlan)

    // Seed a valid CreditLot so we can create reservations for job anomalies.
    // Do this BEFORE planting the unfulfilled subscription so reserveQuotaForJob's
    // ensureLegacySubscriptionLotsSynced cannot auto-heal the planted defect.
    await db.$transaction((tx) =>
      grantCreditLot(tx, {
        organizationId: 'org_rec',
        lotType: 'page_pack',
        sourceType: 'admin_grant',
        sourceId: 'valid_seed',
        planCode: 'pack_100',
        paymentId: 'pay_valid_seed',
        amountPaidPaise: 49900,
        grantedPages: 50,
      }),
    )

    // Completed job with uncommitted reservation & missing `quota_consumed` ledger
    await fakeDb.job.create({
      data: {
        id: 'job_done_uncommitted',
        organizationId: 'org_rec',
        userId: 'u_rec',
        fileName: 'done.pdf',
        fileSize: 500,
        mimeType: 'application/pdf',
        storageKey: 'uploads/org_org_rec/job_done_uncommitted/done.pdf',
        pageCount: 4,
        billablePages: 4,
      },
    })
    await reserveQuotaForJob({
      jobId: 'job_done_uncommitted',
      organizationId: 'org_rec',
      userId: 'u_rec',
      pageCount: 4,
      billablePages: 4,
      fileSize: 500,
    })
    await fakeDb.job.update({
      where: { id: 'job_done_uncommitted' },
      data: { status: 'completed', llmModelUsed: 'rules:v1' },
    })

    // Terminal failed job with unreleased reservation
    await fakeDb.job.create({
      data: {
        id: 'job_failed_unreleased',
        organizationId: 'org_rec',
        userId: 'u_rec',
        fileName: 'failed.pdf',
        fileSize: 500,
        mimeType: 'application/pdf',
        storageKey: 'uploads/org_org_rec/job_failed_unreleased/failed.pdf',
        pageCount: 3,
        billablePages: 3,
      },
    })
    await reserveQuotaForJob({
      jobId: 'job_failed_unreleased',
      organizationId: 'org_rec',
      userId: 'u_rec',
      pageCount: 3,
      billablePages: 3,
      fileSize: 500,
    })
    await fakeDb.job.update({
      where: { id: 'job_failed_unreleased' },
      data: { status: 'failed', errorCode: 'OCR_TIMEOUT' },
    })

    // Stale reservation > 45 minutes old
    await fakeDb.job.create({
      data: {
        id: 'job_stale_res',
        organizationId: 'org_rec',
        userId: 'u_rec',
        fileName: 'stale.pdf',
        fileSize: 500,
        mimeType: 'application/pdf',
        storageKey: 'uploads/org_org_rec/job_stale_res/stale.pdf',
        pageCount: 2,
        billablePages: 2,
        createdAt: new Date(Date.now() - 90 * 60_000),
      },
    })
    await reserveQuotaForJob({
      jobId: 'job_stale_res',
      organizationId: 'org_rec',
      userId: 'u_rec',
      pageCount: 2,
      billablePages: 2,
      fileSize: 500,
    })
    const staleResRow = await fakeDb.quotaReservation.findUnique({
      where: { jobId: 'job_stale_res' },
    })
    await fakeDb.quotaReservation.update({
      where: { id: staleResRow!.id },
      data: { createdAt: new Date(Date.now() - 90 * 60_000) } as never,
    })

    // Plant unfulfilled paid subscription AFTER reserves so legacy sync cannot auto-create its CreditLot.
    await fakeDb.subscription.create({
      data: {
        id: 'sub_unfulfilled_1',
        organizationId: 'org_rec',
        planId: starterPlan!.id,
        purchaseKind: 'subscription',
        status: 'active',
        expectedAmountPaise: 49900,
        expectedCurrency: 'INR',
        grantedPages: 100,
        pagesRemainingMonth: 100,
        razorpayOrderId: 'order_unfulfilled_1',
        razorpayPaymentId: 'pay_unfulfilled_1',
        currentPeriodStart: new Date(),
        currentPeriodEnd: new Date(Date.now() + 30 * 86400_000),
      },
    })

    // Paid CreditLot missing paymentId (`unverified_paid_entitlement` — operator alert!)
    await fakeDb.creditLot.create({
      data: {
        id: 'lot_unverified_1',
        organizationId: 'org_rec',
        lotType: 'page_pack',
        sourceType: 'manual_bad_row',
        sourceId: 'bad_1',
        planCode: 'pack_100',
        paymentId: null,
        amountPaidPaise: 49900,
        grantedPages: 50,
        remainingPages: 50,
        reservedPages: 0,
        consumedPages: 0,
        status: 'active',
        startsAt: new Date(),
      },
    })

    const ledgerCountBefore = await fakeDb.usageLedger.count()
    const lotCountBefore = await fakeDb.creditLot.count()
    const auditCountBefore = await fakeDb.auditLog.count()

    const reportReadOnly = await runFinancialReconciliation()
    assert.equal(reportReadOnly.mode, 'read_only')
    assert.equal(reportReadOnly.clean, false)
    assert.equal(reportReadOnly.summary.repairsExecuted, 0)

    const types = new Set(reportReadOnly.anomalies.map((a) => a.type))
    assert.ok(types.has('paid_order_without_entitlement'))
    assert.ok(types.has('unverified_paid_entitlement'))
    assert.ok(types.has('completed_job_without_consumption'))
    assert.ok(types.has('failed_job_with_unreleased_reservation'))
    assert.ok(types.has('stale_reservation'))
    assert.ok(types.has('ledger_balance_mismatch'))

    // Read-only run made ZERO writes!
    assert.equal(await fakeDb.usageLedger.count(), ledgerCountBefore)
    assert.equal(await fakeDb.creditLot.count(), lotCountBefore)
    assert.equal(await fakeDb.auditLog.count(), auditCountBefore)

    await assert.rejects(
      () => runFinancialReconciliation({ executeRepair: true }),
      /operatorReason/i,
    )

    const repaired = await runFinancialReconciliation({
      executeRepair: true,
      operatorReason: 'Phase 3 incident repair drill #001',
      actorId: 'u_rec',
    })
    assert.equal(repaired.mode, 'repair')
    assert.ok(repaired.summary.repairsExecuted >= 4)

    const auditLogs = await fakeDb.auditLog.findMany({
      where: { action: 'billing.reconciliation_repair' },
    })
    assert.ok(auditLogs.length >= 4)

    const afterRepair = await runFinancialReconciliation()
    const remainingTypes = new Set(afterRepair.anomalies.map((a) => a.type))
    assert.equal(remainingTypes.has('paid_order_without_entitlement'), false)
    assert.equal(remainingTypes.has('completed_job_without_consumption'), false)
    assert.equal(remainingTypes.has('failed_job_with_unreleased_reservation'), false)
    assert.equal(remainingTypes.has('stale_reservation'), false)
    // Unverified paid entitlement is never auto-repaired — requires human review.
    assert.equal(remainingTypes.has('unverified_paid_entitlement'), true)
  })
})
