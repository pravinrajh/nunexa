import type { Prisma, PrismaClient } from '@prisma/client'

export type LedgerEventType =
  | 'quota_reserved'
  | 'quota_adjusted'
  | 'quota_consumed'
  | 'quota_released'
  | 'quota_refunded'
  | 'entitlement_granted'
  | 'entitlement_expired'
  | 'entitlement_revoked'
  | 'reconciliation_adjustment'

export type FundingSource =
  | 'paid_credits'
  | 'subscription_monthly'
  | 'page_pack'
  | 'free_lifetime'
  | 'guest_trial'
  | 'reconciliation'

export type TxLike = Prisma.TransactionClient | PrismaClient

/**
 * Estimate per-page COGS in exact integer paise (₹1.00 = 100 paise).
 * Zero floating-point arithmetic.
 */
export function estimateUnitCostPaise(modelUsed: string | null | undefined): number {
  const m = (modelUsed || '').toLowerCase()
  if (m.startsWith('rules:')) return 0
  if (m.includes('heuristic')) return 1 // ₹0.01 = 1 paisa
  if (m.includes('gemini')) return 8 // ₹0.08 = 8 paise
  if (m.includes('gpt') || m.includes('openai')) return 20 // ₹0.20 = 20 paise
  return 5 // ₹0.05 = 5 paise
}

/**
 * Compute total estimated extraction COGS in exact integer paise.
 */
export function estimateCostPaise(
  modelUsed: string | null | undefined,
  billablePages: number,
): number {
  const pages = Math.max(0, Math.floor(billablePages))
  const unitPaise = estimateUnitCostPaise(modelUsed)
  return pages * unitPaise
}

/**
 * Convert integer paise to INR decimal strictly at the API presentation boundary.
 */
export function paiseToInr(paise: number): number {
  const safe = Math.trunc(paise)
  return Number((safe / 100).toFixed(2))
}

export interface AppendLedgerInput {
  idempotencyKey: string
  eventType: LedgerEventType
  organizationId?: string | null
  guestSessionId?: string | null
  userId?: string | null
  templateId?: string | null
  jobId?: string | null
  pagesDelta?: number
  billablePages?: number
  unitCostPaise?: number
  costInrPaise?: number
  amountPaidPaise?: number
  currency?: string
  fundingSource?: FundingSource | string | null
  planCode?: string | null
  creditLotId?: string | null
  subscriptionId?: string | null
  paymentId?: string | null
  allocationsJson?: string | null
  compensatesLedgerId?: string | null
  tierMixJson?: string | null
  modelUsed?: string | null
}

/**
 * Append an immutable financial record to UsageLedger.
 *
 * Invariants enforced:
 * - Idempotent by `idempotencyKey` (duplicate events never write duplicate rows).
 * - Guest activity (`guestSessionId`) is never attributed to a shared organization (`organizationId` forced null).
 * - All monetary values (`unitCostPaise`, `costInrPaise`, `amountPaidPaise`) must be safe integers.
 * - Existing rows are never updated or deleted; corrections reference `compensatesLedgerId`.
 */
export async function appendLedgerEntry(tx: TxLike, input: AppendLedgerInput) {
  if (!input.idempotencyKey || !input.idempotencyKey.trim()) {
    throw Object.assign(new Error('UsageLedger idempotencyKey is required'), {
      code: 'VALIDATION',
    })
  }
  const key = input.idempotencyKey.trim()

  const isGuest = Boolean(input.guestSessionId && !input.userId)
  const organizationId = isGuest ? null : input.organizationId ?? null
  const guestSessionId = input.guestSessionId ?? null

  if (!organizationId && !guestSessionId) {
    throw Object.assign(
      new Error('UsageLedger entry must belong to either organizationId or guestSessionId'),
      { code: 'VALIDATION' },
    )
  }

  const unitCostPaise = Math.trunc(input.unitCostPaise ?? 0)
  const costInrPaise = Math.trunc(input.costInrPaise ?? 0)
  const amountPaidPaise = Math.trunc(input.amountPaidPaise ?? 0)
  const pagesDelta = Math.trunc(input.pagesDelta ?? 0)
  const billablePages = Math.trunc(input.billablePages ?? 0)

  const existing = await tx.usageLedger.findUnique({
    where: { idempotencyKey: key },
  })
  if (existing) {
    return { entry: existing, alreadyRecorded: true }
  }

  try {
    const entry = await tx.usageLedger.create({
      data: {
        idempotencyKey: key,
        eventType: input.eventType,
        organizationId,
        guestSessionId,
        userId: input.userId ?? null,
        templateId: input.templateId ?? null,
        jobId: input.jobId ?? null,
        pagesDelta,
        billablePages,
        unitCostPaise,
        costInrPaise,
        amountPaidPaise,
        currency: input.currency ?? 'INR',
        fundingSource: input.fundingSource ?? null,
        planCode: input.planCode ?? null,
        creditLotId: input.creditLotId ?? null,
        subscriptionId: input.subscriptionId ?? null,
        paymentId: input.paymentId ?? null,
        allocationsJson: input.allocationsJson ?? null,
        compensatesLedgerId: input.compensatesLedgerId ?? null,
        tierMixJson: input.tierMixJson ?? null,
        modelUsed: input.modelUsed ?? null,
        costInrEstimate: paiseToInr(costInrPaise),
      },
    })
    return { entry, alreadyRecorded: false }
  } catch (err) {
    if ((err as { code?: string })?.code === 'P2002') {
      const raced = await tx.usageLedger.findUnique({ where: { idempotencyKey: key } })
      if (raced) return { entry: raced, alreadyRecorded: true }
    }
    throw err
  }
}

export interface ReconstructedLedgerBalance {
  organizationId: string
  grantedPages: number
  reservedDeltaPages: number
  releasedPages: number
  refundedPages: number
  expiredPages: number
  revokedPages: number
  adjustedPages: number
  consumedPages: number
  reconstructedAvailablePaidPages: number
  totalCostPaise: number
  totalPaidPaise: number
  entryCount: number
}

/**
 * Reconstruct an organization's paid credit balance and financial totals purely from immutable UsageLedger rows.
 */
export async function reconstructOrgBalanceFromLedger(
  tx: TxLike,
  organizationId: string,
): Promise<ReconstructedLedgerBalance> {
  const rows = await tx.usageLedger.findMany({
    where: { organizationId },
    orderBy: { createdAt: 'asc' },
  })

  let grantedPages = 0
  let reservedDeltaPages = 0
  let releasedPages = 0
  let refundedPages = 0
  let expiredPages = 0
  let revokedPages = 0
  let adjustedPages = 0
  let consumedPages = 0
  let netPaidPagesDelta = 0
  let totalCostPaise = 0
  let totalPaidPaise = 0

  for (const r of rows) {
    netPaidPagesDelta += r.pagesDelta
    totalCostPaise += r.costInrPaise
    totalPaidPaise += r.amountPaidPaise

    switch (r.eventType) {
      case 'entitlement_granted':
        grantedPages += Math.max(0, r.pagesDelta)
        break
      case 'quota_reserved':
        reservedDeltaPages += Math.abs(Math.min(0, r.pagesDelta))
        break
      case 'quota_adjusted':
        adjustedPages += r.pagesDelta
        break
      case 'quota_released':
        releasedPages += Math.max(0, r.pagesDelta)
        break
      case 'quota_refunded':
        refundedPages += Math.max(0, r.pagesDelta)
        consumedPages -= Math.abs(r.billablePages)
        break
      case 'entitlement_expired':
        expiredPages += Math.abs(Math.min(0, r.pagesDelta))
        break
      case 'entitlement_revoked':
        revokedPages += Math.abs(Math.min(0, r.pagesDelta))
        break
      case 'reconciliation_adjustment':
        adjustedPages += r.pagesDelta
        break
      case 'quota_consumed':
        consumedPages += Math.max(0, r.billablePages)
        break
      default:
        break
    }
  }

  return {
    organizationId,
    grantedPages,
    reservedDeltaPages,
    releasedPages,
    refundedPages,
    expiredPages,
    revokedPages,
    adjustedPages,
    consumedPages: Math.max(0, consumedPages),
    reconstructedAvailablePaidPages: netPaidPagesDelta,
    totalCostPaise,
    totalPaidPaise,
    entryCount: rows.length,
  }
}
