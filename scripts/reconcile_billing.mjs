#!/usr/bin/env node
/**
 * Phase 3 Financial Reconciliation CLI
 *
 * Read-only by default! Scans Subscriptions, CreditLots, QuotaReservations, Jobs, and UsageLedger
 * to produce a JSON reconciliation report without modifying any financial records.
 *
 * Explicit repair requires BOTH `--execute-repair` and `--reason="<text>"`.
 *
 * Usage:
 *   DATABASE_URL="..." node scripts/reconcile_billing.mjs
 *   INTERNAL_JOB_EVENT_SECRET="..." WEB_URL="http://localhost:3000" node scripts/reconcile_billing.mjs --via-http
 */

import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const scriptDir = path.dirname(fileURLToPath(import.meta.url))

function parseArgValue(prefix) {
  const hit = process.argv.find((a) => a.startsWith(prefix))
  return hit ? hit.slice(prefix.length).trim() : ''
}

async function runViaHttp() {
  const base = (process.env.WEB_URL || process.env.NEXTAUTH_URL || 'http://localhost:3000').replace(
    /\/$/,
    '',
  )
  const secret = process.env.INTERNAL_JOB_EVENT_SECRET || process.env.INTERNAL_SERVICE_SECRET
  if (!secret) {
    console.error('ERROR: INTERNAL_JOB_EVENT_SECRET is required for --via-http')
    process.exit(2)
  }
  const executeRepair = process.argv.includes('--execute-repair')
  const reason = parseArgValue('--reason=')
  if (executeRepair && !reason) {
    console.error('ERROR: --reason="..." is required when --execute-repair is set')
    process.exit(2)
  }

  const res = await fetch(`${base}/api/internal/ops`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Internal-Secret': secret,
    },
    body: JSON.stringify({
      actions: ['reconcile'],
      execute_repair: executeRepair,
      operator_reason: reason || undefined,
    }),
  })
  const data = await res.json()
  console.log(JSON.stringify(data, null, 2))
  if (!res.ok || data?.reconciliation?.clean === false) {
    process.exit(1)
  }
}

async function runDirectReadOnly() {
  if (!process.env.DATABASE_URL) {
    console.error('ERROR: DATABASE_URL is required (or pass --via-http with WEB_URL)')
    process.exit(2)
  }
  if (process.argv.includes('--execute-repair')) {
    console.error(
      'Direct CLI mode is strictly read-only. To run transactional audited repairs, pass --via-http --execute-repair --reason="..."',
    )
    process.exit(2)
  }

  const webNodeModules = path.resolve(scriptDir, '../apps/web/node_modules')
  const { PrismaClient } = require(path.join(webNodeModules, '@prisma/client'))
  const prisma = new PrismaClient()

  try {
    const [
      ordersMissingLot,
      unverifiedLots,
      duplicateSubPayments,
      negativeLots,
      staleReservations,
      unreleasedFailed,
      completedMissingConsumption,
    ] = await Promise.all([
      prisma.$queryRawUnsafe(`
        SELECT s.id, s."organizationId", s."razorpayOrderId", s."razorpayPaymentId", s.status
        FROM "Subscription" s
        LEFT JOIN "CreditLot" cl ON cl."sourceType" = 'subscription_order' AND cl."sourceId" = s.id
        WHERE s.status IN ('active', 'superseded') AND cl.id IS NULL
      `),
      prisma.$queryRawUnsafe(`
        SELECT id, "organizationId", "lotType", "planCode", "grantedPages", "amountPaidPaise"
        FROM "CreditLot"
        WHERE "lotType" IN ('subscription_monthly', 'page_pack')
          AND "amountPaidPaise" > 0
          AND "paymentId" IS NULL
      `),
      prisma.$queryRawUnsafe(`
        SELECT "razorpayPaymentId", COUNT(*)::int AS cnt, ARRAY_AGG(id) AS ids
        FROM "Subscription"
        WHERE "razorpayPaymentId" IS NOT NULL
        GROUP BY "razorpayPaymentId"
        HAVING COUNT(*) > 1
      `),
      prisma.$queryRawUnsafe(`
        SELECT id, "organizationId", "remainingPages", "reservedPages", "consumedPages"
        FROM "CreditLot"
        WHERE "remainingPages" < 0 OR "reservedPages" < 0 OR "consumedPages" < 0
      `),
      prisma.$queryRawUnsafe(`
        SELECT id, "jobId", "organizationId", "reservedPages", "createdAt"
        FROM "QuotaReservation"
        WHERE status = 'reserved' AND "createdAt" < (NOW() - INTERVAL '45 minutes')
      `),
      prisma.$queryRawUnsafe(`
        SELECT qr.id, qr."jobId", qr."organizationId", qr."reservedPages", j.status AS job_status
        FROM "QuotaReservation" qr
        JOIN "Job" j ON j.id = qr."jobId"
        WHERE qr.status = 'reserved' AND j.status IN ('failed', 'canceled')
      `),
      prisma.$queryRawUnsafe(`
        SELECT j.id, j."organizationId", j."billablePages"
        FROM "Job" j
        LEFT JOIN "UsageLedger" ul ON ul."jobId" = j.id AND ul."eventType" = 'quota_consumed'
        WHERE j.status = 'completed' AND ul.id IS NULL
      `),
    ])

    const report = {
      mode: 'read_only',
      checkedAt: new Date().toISOString(),
      ordersMissingLot,
      unverifiedLots,
      duplicateSubPayments,
      negativeLots,
      staleReservations,
      unreleasedFailed,
      completedMissingConsumption,
    }
    const clean = Object.entries(report)
      .filter(([, v]) => Array.isArray(v))
      .every(([, v]) => v.length === 0)
    console.log(JSON.stringify({ clean, ...report }, null, 2))
    if (!clean) process.exit(1)
  } finally {
    await prisma.$disconnect()
  }
}

const fn = process.argv.includes('--via-http') ? runViaHttp : runDirectReadOnly
fn().catch((err) => {
  console.error('Reconciliation error:', err.message)
  process.exit(1)
})
