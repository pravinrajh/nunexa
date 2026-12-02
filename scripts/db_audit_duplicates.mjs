#!/usr/bin/env node
/**
 * Pre-migration duplicate & negative-balance audit for UsageLedger, ApiKey, and Subscription.
 * Read-only; reports duplicate or inconsistent rows in JSON without mutating data.
 *
 * Usage:
 *   DATABASE_URL="..." node scripts/db_audit_duplicates.mjs
 */

import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const webNodeModules = path.resolve(scriptDir, '../apps/web/node_modules')
const { PrismaClient } = require(path.join(webNodeModules, '@prisma/client'))

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('ERROR: DATABASE_URL is required')
    process.exit(2)
  }
  const prisma = new PrismaClient()
  try {
    const usageDupes = await prisma.$queryRawUnsafe(`
      SELECT "jobId", COUNT(*)::int AS cnt, ARRAY_AGG(id ORDER BY "createdAt" ASC) AS ids
      FROM "UsageLedger"
      WHERE "jobId" IS NOT NULL
      GROUP BY "jobId"
      HAVING COUNT(*) > 1
    `)
    const prefixDupes = await prisma.$queryRawUnsafe(`
      SELECT "keyPrefix", COUNT(*)::int AS cnt, ARRAY_AGG(id ORDER BY "createdAt" ASC) AS ids
      FROM "ApiKey"
      GROUP BY "keyPrefix"
      HAVING COUNT(*) > 1
    `)
    const orderDupes = await prisma.$queryRawUnsafe(`
      SELECT "razorpayOrderId", COUNT(*)::int AS cnt, ARRAY_AGG(id ORDER BY "createdAt" ASC) AS ids
      FROM "Subscription"
      WHERE "razorpayOrderId" IS NOT NULL
      GROUP BY "razorpayOrderId"
      HAVING COUNT(*) > 1
    `)
    const paymentDupes = await prisma.$queryRawUnsafe(`
      SELECT "razorpayPaymentId", COUNT(*)::int AS cnt, ARRAY_AGG(id ORDER BY "createdAt" ASC) AS ids
      FROM "Subscription"
      WHERE "razorpayPaymentId" IS NOT NULL
      GROUP BY "razorpayPaymentId"
      HAVING COUNT(*) > 1
    `)
    const negativeSubs = await prisma.$queryRawUnsafe(`
      SELECT id, "organizationId", "pagesRemainingMonth"
      FROM "Subscription"
      WHERE "pagesRemainingMonth" < 0
    `)

    const hasCriticalBlockingDupes =
      (Array.isArray(orderDupes) && orderDupes.length > 0) ||
      (Array.isArray(paymentDupes) && paymentDupes.length > 0) ||
      (Array.isArray(negativeSubs) && negativeSubs.length > 0)

    const report = {
      usageLedgerDuplicateJobIds: usageDupes,
      apiKeyDuplicatePrefixes: prefixDupes,
      subscriptionDuplicateOrderIds: orderDupes,
      subscriptionDuplicatePaymentIds: paymentDupes,
      negativeSubscriptions: negativeSubs,
      safeForPhase3Migration: !hasCriticalBlockingDupes,
    }
    console.log(JSON.stringify(report, null, 2))
    if (hasCriticalBlockingDupes) {
      process.exit(1)
    }
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error('Audit failed:', err.message)
  process.exit(1)
})
