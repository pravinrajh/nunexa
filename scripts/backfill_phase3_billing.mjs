#!/usr/bin/env node
/**
 * Phase 3 Idempotent Billing Backfill Script
 *
 * Safely backfills CreditLot rows and entitlement_granted UsageLedger entries for historical
 * active Subscriptions without losing any existing page balances or overwriting existing CreditLots.
 *
 * Dry-run by default; pass `--apply` to execute inside transactions.
 *
 * Usage:
 *   DATABASE_URL="..." node scripts/backfill_phase3_billing.mjs
 *   DATABASE_URL="..." node scripts/backfill_phase3_billing.mjs --apply
 */

import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const webNodeModules = path.resolve(scriptDir, '../apps/web/node_modules')
const { PrismaClient } = require(path.join(webNodeModules, '@prisma/client'))

export async function runPhase3Backfill(prisma, { apply = false } = {}) {
  const subs = await prisma.subscription.findMany({
    where: { status: { in: ['active', 'superseded', 'expired'] } },
    include: { plan: { include: { limits: true } } },
    orderBy: { createdAt: 'asc' },
  })

  let inspected = 0
  let createdLots = 0
  let createdGrantLedgers = 0
  let preservedPagesTotal = 0

  for (const sub of subs) {
    inspected += 1
    const existingLot = await prisma.creditLot.findUnique({
      where: {
        sourceType_sourceId: {
          sourceType: 'subscription_order',
          sourceId: sub.id,
        },
      },
    })
    if (existingLot) continue

    const granted = Math.max(
      sub.grantedPages || 0,
      sub.plan?.limits?.pagesGranted || 0,
      sub.pagesRemainingMonth,
    )
    const remaining = Math.max(0, sub.pagesRemainingMonth)
    const consumed = Math.max(0, granted - remaining)
    const lotType = sub.purchaseKind === 'page_pack' ? 'page_pack' : 'subscription_monthly'
    const now = new Date()
    const isExpired = Boolean(sub.currentPeriodEnd && sub.currentPeriodEnd <= now && lotType !== 'page_pack')
    const status = isExpired ? 'expired' : remaining === 0 ? 'exhausted' : 'active'

    preservedPagesTotal += isExpired ? 0 : remaining

    if (apply) {
      await prisma.$transaction(async (tx) => {
        const lot = await tx.creditLot.create({
          data: {
            id: `clot_bf_${sub.id}`,
            organizationId: sub.organizationId,
            lotType,
            sourceType: 'subscription_order',
            sourceId: sub.id,
            subscriptionId: sub.id,
            planCode: sub.plan?.code || 'starter',
            orderId: sub.razorpayOrderId ?? null,
            paymentId: sub.razorpayPaymentId ?? null,
            amountPaidPaise: sub.expectedAmountPaise || sub.plan?.limits?.priceInrPaise || 0,
            currency: sub.expectedCurrency || 'INR',
            grantedPages: granted,
            remainingPages: isExpired ? 0 : remaining,
            reservedPages: 0,
            consumedPages: consumed,
            status,
            startsAt: sub.currentPeriodStart ?? sub.createdAt,
            expiresAt: lotType === 'page_pack' ? null : sub.currentPeriodEnd,
            metadataJson: JSON.stringify({ backfilledByScript: true }),
          },
        })
        createdLots += 1

        if (!isExpired && remaining > 0) {
          const idem = `grant:backfill:${sub.id}`
          const existingLedger = await tx.usageLedger.findUnique({
            where: { idempotencyKey: idem },
          })
          if (!existingLedger) {
            await tx.usageLedger.create({
              data: {
                idempotencyKey: idem,
                eventType: 'entitlement_granted',
                organizationId: sub.organizationId,
                pagesDelta: remaining,
                billablePages: 0,
                amountPaidPaise: lot.amountPaidPaise,
                currency: 'INR',
                fundingSource: lotType,
                planCode: lot.planCode,
                creditLotId: lot.id,
                subscriptionId: sub.id,
                paymentId: sub.razorpayPaymentId ?? null,
                costInrEstimate: 0,
              },
            })
            createdGrantLedgers += 1
          }
        }
      })
    } else {
      createdLots += 1
      if (!isExpired && remaining > 0) createdGrantLedgers += 1
    }
  }

  return {
    mode: apply ? 'applied' : 'dry_run',
    inspectedSubscriptions: inspected,
    lotsCreatedOrPlanned: createdLots,
    grantLedgersCreatedOrPlanned: createdGrantLedgers,
    preservedActivePagesTotal: preservedPagesTotal,
  }
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('ERROR: DATABASE_URL is required')
    process.exit(2)
  }
  const apply = process.argv.includes('--apply')
  const prisma = new PrismaClient()
  try {
    const result = await runPhase3Backfill(prisma, { apply })
    console.log(JSON.stringify(result, null, 2))
  } finally {
    await prisma.$disconnect()
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('Backfill failed:', err.message)
    process.exit(1)
  })
}
