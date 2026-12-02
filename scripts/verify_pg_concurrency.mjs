#!/usr/bin/env node
/**
 * Real PostgreSQL Concurrency & Constraint Integration Verification (Phase 3)
 *
 * Executes actual multi-connection PostgreSQL row-level locking (`SELECT ... FOR UPDATE`),
 * `CHECK ("remainingPages" >= 0)` database invariants, and the `UsageLedger_immutable_trg`
 * immutability trigger against a disposable PostgreSQL database (`TEST_DATABASE_URL`).
 *
 * IMPORTANT: Never fakes success when PostgreSQL is unreachable — exits with code 2 and an
 * explicit `POSTGRES_UNAVAILABLE` diagnostic so operators/CI know live PG tests did not run.
 *
 * Usage:
 *   TEST_DATABASE_URL="postgresql://..." node scripts/verify_pg_concurrency.mjs
 */

import path from 'node:path'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const webNodeModules = path.resolve(scriptDir, '../apps/web/node_modules')
const { PrismaClient } = require(path.join(webNodeModules, '@prisma/client'))

async function reserveSevenPagesOnRealPg(prisma, orgId, jobId) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${orgId} FOR UPDATE`
    const lots = await tx.$queryRaw`
      SELECT id, "remainingPages"
      FROM "CreditLot"
      WHERE "organizationId" = ${orgId} AND status = 'active' AND "remainingPages" > 0
      FOR UPDATE
    `
    const lot = lots[0]
    if (!lot || lot.remainingPages < 7) {
      const err = new Error('INSUFFICIENT_QUOTA')
      err.code = 'INSUFFICIENT_QUOTA'
      throw err
    }

    const updated = await tx.creditLot.updateMany({
      where: { id: lot.id, remainingPages: { gte: 7 } },
      data: {
        remainingPages: { decrement: 7 },
        reservedPages: { increment: 7 },
      },
    })
    if (updated.count !== 1) {
      const err = new Error('INSUFFICIENT_QUOTA')
      err.code = 'INSUFFICIENT_QUOTA'
      throw err
    }

    await tx.quotaReservation.create({
      data: {
        jobId,
        idempotencyKey: `pg_test_res:${jobId}`,
        organizationId: orgId,
        fundingSource: 'paid_credits',
        reservedPages: 7,
        status: 'reserved',
        allocationsJson: JSON.stringify([{ lotId: lot.id, pages: 7 }]),
      },
    })

    await tx.usageLedger.create({
      data: {
        idempotencyKey: `pg_test_ledger:${jobId}`,
        eventType: 'quota_reserved',
        organizationId: orgId,
        jobId,
        billablePages: 7,
        pagesDelta: 0,
        fundingSource: 'page_pack',
        planCode: 'pack_100',
        creditLotId: lot.id,
      },
    })
    return { ok: true, jobId }
  })
}

async function main() {
  const dbUrl = process.env.TEST_DATABASE_URL
  if (!dbUrl) {
    console.error(
      'POSTGRES_UNAVAILABLE: Set TEST_DATABASE_URL to a disposable PostgreSQL database to run live PostgreSQL concurrency verification.',
    )
    process.exit(2)
  }

  const clientA = new PrismaClient({ datasources: { db: { url: dbUrl } } })
  const clientB = new PrismaClient({ datasources: { db: { url: dbUrl } } })
  const suffix = Date.now().toString(36)
  const orgId = `org_pg_race_${suffix}`
  const lotId = `lot_pg_race_${suffix}`
  const jobA = `job_pg_a_${suffix}`
  const jobB = `job_pg_b_${suffix}`

  try {
    await clientA.$queryRaw`SELECT 1`
  } catch (err) {
    console.error(`POSTGRES_UNAVAILABLE: Cannot connect to TEST_DATABASE_URL (${err.message})`)
    await clientA.$disconnect().catch(() => {})
    await clientB.$disconnect().catch(() => {})
    process.exit(2)
  }

  try {
    await clientA.organization.create({
      data: { id: orgId, name: 'PG Concurrency Org', status: 'active' },
    })
    await clientA.creditLot.create({
      data: {
        id: lotId,
        organizationId: orgId,
        lotType: 'page_pack',
        sourceType: 'pg_test',
        sourceId: suffix,
        planCode: 'pack_100',
        paymentId: `pay_pg_${suffix}`,
        amountPaidPaise: 49900,
        grantedPages: 10,
        remainingPages: 10,
        reservedPages: 0,
        consumedPages: 0,
        status: 'active',
      },
    })
    await Promise.all([
      clientA.job.create({
        data: {
          id: jobA,
          organizationId: orgId,
          fileName: 'a.pdf',
          fileSize: 100,
          mimeType: 'application/pdf',
          storageKey: `uploads/${orgId}/a.pdf`,
          pageCount: 7,
          billablePages: 7,
        },
      }),
      clientB.job.create({
        data: {
          id: jobB,
          organizationId: orgId,
          fileName: 'b.pdf',
          fileSize: 100,
          mimeType: 'application/pdf',
          storageKey: `uploads/${orgId}/b.pdf`,
          pageCount: 7,
          billablePages: 7,
        },
      }),
    ])

    // 1) Fire simultaneous transactions across TWO SEPARATE PrismaClient connection pools!
    const outcomes = await Promise.allSettled([
      reserveSevenPagesOnRealPg(clientA, orgId, jobA),
      reserveSevenPagesOnRealPg(clientB, orgId, jobB),
    ])
    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled')
    const rejected = outcomes.filter((o) => o.status === 'rejected')
    assert.equal(fulfilled.length, 1, 'Expected exactly 1 concurrent reservation to succeed')
    assert.equal(rejected.length, 1, 'Expected 1 concurrent reservation to fail with INSUFFICIENT_QUOTA')

    const lotAfter = await clientA.creditLot.findUnique({ where: { id: lotId } })
    assert.equal(lotAfter.remainingPages, 3)
    assert.equal(lotAfter.reservedPages, 7)

    // 2) Verify PostgreSQL CHECK ("remainingPages" >= 0) rejects direct negative updates!
    await assert.rejects(() =>
      clientA.$executeRaw`UPDATE "CreditLot" SET "remainingPages" = -1 WHERE id = ${lotId}`,
    )

    // 3) Verify PostgreSQL UsageLedger_immutable_trg rejects UPDATE and DELETE!
    const ledgerRow = await clientA.usageLedger.findFirst({ where: { organizationId: orgId } })
    assert.ok(ledgerRow)
    await assert.rejects(() =>
      clientA.$executeRaw`UPDATE "UsageLedger" SET "billablePages" = 999 WHERE id = ${ledgerRow.id}`,
    )
    await assert.rejects(() =>
      clientA.$executeRaw`DELETE FROM "UsageLedger" WHERE id = ${ledgerRow.id}`,
    )

    console.log(
      JSON.stringify(
        {
          ok: true,
          verified: [
            'multi_connection_for_update_10_vs_2x7',
            'credit_lot_nonnegative_check_constraint',
            'usage_ledger_immutability_trigger',
          ],
        },
        null,
        2,
      ),
    )
  } finally {
    await clientA.$disconnect().catch(() => {})
    await clientB.$disconnect().catch(() => {})
  }
}

main().catch((err) => {
  console.error('PG concurrency verification failed:', err)
  process.exit(1)
})
