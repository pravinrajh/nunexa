import type { CreditLot } from '@prisma/client'
import { appendLedgerEntry, type TxLike } from '@/backend/ledger'
import { ensurePlansSeeded, getStaticPlanDef } from '@/backend/plans'

export interface CreditAllocation {
  lotId: string
  lotType: string
  planCode: string
  subscriptionId: string | null
  paymentId: string | null
  pages: number
}

/**
 * Deterministic ordering of spendable CreditLots:
 * 1. Expiring lots first (Earliest Expiration First / FEFO — e.g. monthly subscription allocations).
 * 2. Non-expiring lots second (e.g. prepaid page packs where `expiresAt` is null).
 * 3. Oldest createdAt, then id tie-breaker (FIFO).
 */
export function sortSpendableCreditLots<
  T extends { expiresAt: Date | null; createdAt: Date; id: string },
>(lots: T[]): T[] {
  return [...lots].sort((a, b) => {
    if (a.expiresAt && b.expiresAt) {
      const diff = a.expiresAt.getTime() - b.expiresAt.getTime()
      if (diff !== 0) return diff
    } else if (a.expiresAt && !b.expiresAt) {
      return -1
    } else if (!a.expiresAt && b.expiresAt) {
      return 1
    }
    const cDiff = a.createdAt.getTime() - b.createdAt.getTime()
    if (cDiff !== 0) return cDiff
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}

/**
 * Synchronize legacy active `Subscription` rows that were created prior to Phase 3 (or directly in unit tests)
 * without an associated `CreditLot`, ensuring zero orphaned balances and full backward compatibility.
 */
export async function ensureLegacySubscriptionLotsSynced(
  tx: TxLike,
  organizationId: string,
): Promise<void> {
  const subs = await tx.subscription.findMany({
    where: { organizationId, status: 'active' },
    include: { plan: { include: { limits: true } } },
    orderBy: { createdAt: 'asc' },
  })

  for (const sub of subs) {
    const existingLot = await tx.creditLot.findUnique({
      where: {
        sourceType_sourceId: {
          sourceType: 'subscription_order',
          sourceId: sub.id,
        },
      },
    })

    if (!existingLot) {
      const granted = Math.max(
        sub.grantedPages || 0,
        sub.plan?.limits?.pagesGranted || 0,
        sub.pagesRemainingMonth,
      )
      const remaining = Math.max(0, sub.pagesRemainingMonth)
      const consumed = Math.max(0, granted - remaining)
      const lotType = sub.purchaseKind === 'page_pack' ? 'page_pack' : 'subscription_monthly'

      const createdLot = await tx.creditLot.create({
        data: {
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
          remainingPages: remaining,
          reservedPages: 0,
          consumedPages: consumed,
          status: remaining > 0 ? 'active' : 'exhausted',
          startsAt: sub.currentPeriodStart ?? sub.createdAt,
          expiresAt: sub.purchaseKind === 'page_pack' ? null : sub.currentPeriodEnd,
          metadataJson: JSON.stringify({ syncedFromLegacySubscription: true }),
        },
      })

      if (remaining > 0) {
        await appendLedgerEntry(tx, {
          idempotencyKey: `grant:legacy_sync:${sub.id}`,
          eventType: 'entitlement_granted',
          organizationId: sub.organizationId,
          pagesDelta: remaining,
          billablePages: 0,
          amountPaidPaise: createdLot.amountPaidPaise,
          fundingSource: lotType,
          planCode: createdLot.planCode,
          creditLotId: createdLot.id,
          subscriptionId: sub.id,
          paymentId: sub.razorpayPaymentId ?? null,
        })
      }
    } else if (
      existingLot.reservedPages === 0 &&
      existingLot.remainingPages !== sub.pagesRemainingMonth &&
      existingLot.status === 'active'
    ) {
      // If legacy direct DB update mutated Subscription.pagesRemainingMonth while no reservations are in-flight,
      // reconcile the lot via an auditable adjustment so balances never diverge.
      const delta = sub.pagesRemainingMonth - existingLot.remainingPages
      const nextRemaining = Math.max(0, sub.pagesRemainingMonth)
      await tx.creditLot.update({
        where: { id: existingLot.id },
        data: {
          remainingPages: nextRemaining,
          consumedPages: Math.max(0, existingLot.grantedPages - nextRemaining),
          status: nextRemaining === 0 ? 'exhausted' : 'active',
        },
      })
      if (delta !== 0) {
        await appendLedgerEntry(tx, {
          idempotencyKey: `sync_adj:${existingLot.id}:${existingLot.remainingPages}_to_${nextRemaining}:${Date.now()}`,
          eventType: 'reconciliation_adjustment',
          organizationId: sub.organizationId,
          pagesDelta: delta,
          billablePages: 0,
          fundingSource: 'reconciliation',
          planCode: existingLot.planCode,
          creditLotId: existingLot.id,
          subscriptionId: sub.id,
        })
      }
    }
  }
}

/**
 * Expire any CreditLots and recurring Subscriptions whose validity window has elapsed.
 * Writes compensating `entitlement_expired` ledger entries so ledger balance reconstruction stays exact.
 */
export async function expireDueEntitlements(
  tx: TxLike,
  organizationId: string,
  now: Date = new Date(),
): Promise<{ expiredLots: number; expiredPages: number; expiredSubscriptions: number }> {
  await ensureLegacySubscriptionLotsSynced(tx, organizationId)

  const dueLots = await tx.creditLot.findMany({
    where: {
      organizationId,
      status: 'active',
      expiresAt: { not: null, lte: now },
    },
  })

  let expiredLots = 0
  let expiredPages = 0

  for (const lot of dueLots) {
    const unused = Math.max(0, lot.remainingPages)
    const updated = await tx.creditLot.updateMany({
      where: { id: lot.id, status: 'active' },
      data: {
        status: 'expired',
        remainingPages: 0,
      },
    })
    if (updated.count > 0) {
      expiredLots += 1
      expiredPages += unused
      if (lot.subscriptionId) {
        await tx.subscription.updateMany({
          where: { id: lot.subscriptionId },
          data: { pagesRemainingMonth: 0 },
        })
      }
      if (unused > 0) {
        await appendLedgerEntry(tx, {
          idempotencyKey: `expire:lot:${lot.id}`,
          eventType: 'entitlement_expired',
          organizationId,
          pagesDelta: -unused,
          billablePages: 0,
          fundingSource: lot.lotType,
          planCode: lot.planCode,
          creditLotId: lot.id,
          subscriptionId: lot.subscriptionId,
          paymentId: lot.paymentId,
        })
      }
    }
  }

  const expiredSubUpdate = await tx.subscription.updateMany({
    where: {
      organizationId,
      purchaseKind: 'subscription',
      status: 'active',
      currentPeriodEnd: { not: null, lte: now },
    },
    data: {
      status: 'expired',
      pagesRemainingMonth: 0,
    },
  })

  return {
    expiredLots,
    expiredPages,
    expiredSubscriptions: expiredSubUpdate.count,
  }
}

export interface GrantCreditLotOptions {
  organizationId: string
  lotType: 'subscription_monthly' | 'page_pack' | 'promo' | 'reconciliation_adjustment'
  sourceType: 'subscription_order' | 'subscription_renewal' | 'admin_grant' | 'reconciliation'
  sourceId: string
  subscriptionId?: string | null
  planCode: string
  orderId?: string | null
  paymentId?: string | null
  amountPaidPaise?: number
  currency?: string
  grantedPages: number
  startsAt?: Date
  expiresAt?: Date | null
  metadata?: Record<string, unknown>
}

/**
 * Idempotently create a CreditLot and record its `entitlement_granted` UsageLedger entry.
 */
export async function grantCreditLot(
  tx: TxLike,
  opts: GrantCreditLotOptions,
): Promise<{ lot: CreditLot; alreadyGranted: boolean }> {
  const existing = await tx.creditLot.findUnique({
    where: {
      sourceType_sourceId: {
        sourceType: opts.sourceType,
        sourceId: opts.sourceId,
      },
    },
  })
  if (existing) {
    return { lot: existing, alreadyGranted: true }
  }

  const pages = Math.max(0, Math.floor(opts.grantedPages))
  const paidPaise = Math.max(0, Math.trunc(opts.amountPaidPaise ?? 0))

  const lot = await tx.creditLot.create({
    data: {
      organizationId: opts.organizationId,
      lotType: opts.lotType,
      sourceType: opts.sourceType,
      sourceId: opts.sourceId,
      subscriptionId: opts.subscriptionId ?? null,
      planCode: opts.planCode,
      orderId: opts.orderId ?? null,
      paymentId: opts.paymentId ?? null,
      amountPaidPaise: paidPaise,
      currency: opts.currency ?? 'INR',
      grantedPages: pages,
      remainingPages: pages,
      reservedPages: 0,
      consumedPages: 0,
      status: pages > 0 ? 'active' : 'exhausted',
      startsAt: opts.startsAt ?? new Date(),
      expiresAt: opts.expiresAt ?? null,
      metadataJson: opts.metadata ? JSON.stringify(opts.metadata) : null,
    },
  })

  await appendLedgerEntry(tx, {
    idempotencyKey: `grant:${opts.sourceType}:${opts.sourceId}`,
    eventType: 'entitlement_granted',
    organizationId: opts.organizationId,
    pagesDelta: pages,
    billablePages: 0,
    amountPaidPaise: paidPaise,
    currency: opts.currency ?? 'INR',
    fundingSource: opts.lotType,
    planCode: opts.planCode,
    creditLotId: lot.id,
    subscriptionId: opts.subscriptionId ?? null,
    paymentId: opts.paymentId ?? null,
  })

  return { lot, alreadyGranted: false }
}

/**
 * Mirror a CreditLot's remainingPages onto its linked Subscription.pagesRemainingMonth
 * so legacy consumers and UI fields stay synchronized within the same transaction.
 */
export async function syncLinkedSubscriptionBalance(
  tx: TxLike,
  subscriptionId: string | null | undefined,
): Promise<void> {
  if (!subscriptionId) return
  const lots = await tx.creditLot.findMany({
    where: {
      subscriptionId,
      status: 'active',
    },
  })
  const totalForSub = lots.reduce((acc, l) => acc + Math.max(0, l.remainingPages), 0)
  await tx.subscription.updateMany({
    where: { id: subscriptionId },
    data: { pagesRemainingMonth: totalForSub },
  })
}

const PLAN_TIER_RANK: Record<string, number> = {
  guest: 0,
  free: 1,
  pack_100: 2,
  starter: 2,
  pack_500: 3,
  pro: 3,
  pack_2500: 4,
  b2b: 4,
}

/**
 * Resolve effective plan code & limits for an organization or guest caller.
 * Uses the highest active non-expired subscription or page-pack tier, falling back to `free` / `guest`.
 */
export async function resolveEffectivePlanLimits(
  tx: TxLike,
  opts: { organizationId?: string | null; isGuest?: boolean; now?: Date },
) {
  await ensurePlansSeeded()
  const now = opts.now ?? new Date()

  if (opts.isGuest || !opts.organizationId) {
    const guestPlan = await tx.plan.findUnique({ where: { code: 'guest' }, include: { limits: true } })
    const fallback = getStaticPlanDef('guest')!
    return {
      planCode: 'guest',
      planType: 'free' as const,
      maxPagesPerJob: guestPlan?.limits?.maxPagesPerJob ?? fallback.maxPagesPerJob,
      maxFileBytes: guestPlan?.limits?.maxFileBytes ?? fallback.maxFileBytes,
      maxPagesMonth: null,
      maxJobsLifetime: guestPlan?.limits?.maxJobsLifetime ?? fallback.maxJobsLifetime,
      cameraPageMultiplier: guestPlan?.limits?.cameraPageMultiplier ?? fallback.cameraPageMultiplier,
    }
  }

  await ensureLegacySubscriptionLotsSynced(tx, opts.organizationId)

  const activeSub = await tx.subscription.findFirst({
    where: {
      organizationId: opts.organizationId,
      purchaseKind: 'subscription',
      status: 'active',
      OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }],
    },
    include: { plan: { include: { limits: true } } },
    orderBy: { createdAt: 'desc' },
  })

  const activeLots = await tx.creditLot.findMany({
    where: {
      organizationId: opts.organizationId,
      status: 'active',
      remainingPages: { gt: 0 },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
  })

  let chosenCode = activeSub?.plan?.code ?? (activeLots.length > 0 ? activeLots[0].planCode : 'free')
  for (const lot of activeLots) {
    if ((PLAN_TIER_RANK[lot.planCode] ?? 0) > (PLAN_TIER_RANK[chosenCode] ?? 0)) {
      chosenCode = lot.planCode
    }
  }

  const plan = await tx.plan.findUnique({ where: { code: chosenCode }, include: { limits: true } })
  const fallback = getStaticPlanDef(chosenCode) ?? getStaticPlanDef('free')!

  // Monthly page ceiling applies only when operating solely under a recurring monthly subscription with no extra page-pack credits
  const hasPackCredits = activeLots.some((l) => l.lotType === 'page_pack' && l.remainingPages > 0)
  const maxPagesMonth = hasPackCredits
    ? null
    : activeSub?.plan?.limits?.maxPagesMonth ?? plan?.limits?.maxPagesMonth ?? fallback.maxPagesMonth

  return {
    planCode: plan?.code ?? fallback.code,
    planType: (plan?.planType ?? fallback.planType) as 'free' | 'subscription' | 'page_pack',
    maxPagesPerJob: plan?.limits?.maxPagesPerJob ?? fallback.maxPagesPerJob,
    maxFileBytes: plan?.limits?.maxFileBytes ?? fallback.maxFileBytes,
    maxPagesMonth,
    maxJobsLifetime: plan?.limits?.maxJobsLifetime ?? fallback.maxJobsLifetime,
    cameraPageMultiplier: plan?.limits?.cameraPageMultiplier ?? fallback.cameraPageMultiplier,
  }
}
