import { db } from '@/backend/db'
import { paiseToInr } from '@/backend/ledger'
import { commitQuotaReservation } from '@/backend/quota'

/**
 * Record usage and commit quota reservation idempotently for a completed job.
 */
export async function recordUsage(opts: {
  organizationId: string
  userId?: string | null
  templateId?: string | null
  jobId: string
  billablePages?: number | null
  modelUsed?: string | null
  tierMixJson?: string | null
  usedFallback?: boolean
}) {
  const result = await commitQuotaReservation({
    jobId: opts.jobId,
    billablePages: opts.billablePages,
    modelUsed: opts.modelUsed,
    usedFallback: opts.usedFallback,
    templateId: opts.templateId,
    tierMixJson: opts.tierMixJson,
  })
  return result.ledgerEntry
}

/**
 * Aggregate net consumed usage and integer-paise cost estimates by template.
 * Accounts for compensating `quota_refunded` entries without mutating historical records.
 */
export async function usageByTemplate(
  organizationId: string,
  from?: Date,
  to?: Date,
) {
  const where: {
    organizationId: string
    eventType: { in: string[] }
    createdAt?: { gte?: Date; lte?: Date }
  } = {
    organizationId,
    eventType: { in: ['quota_consumed', 'quota_refunded'] },
  }
  if (from || to) {
    where.createdAt = {}
    if (from) where.createdAt.gte = from
    if (to) where.createdAt.lte = to
  }

  const rows = await db.usageLedger.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: 5000,
  })

  const byTemplate = new Map<
    string,
    {
      template_id: string | null
      jobs: number
      billable_pages: number
      cost_paise: number
    }
  >()

  let totalJobs = 0
  let totalBillablePages = 0
  let totalCostPaise = 0

  for (const r of rows) {
    const isRefund = r.eventType === 'quota_refunded'
    const jobDelta = isRefund ? -1 : 1
    const pages = isRefund ? -Math.abs(r.billablePages) : Math.max(0, r.billablePages)
    // Prefer integer `costInrPaise`; fall back to legacy `costInrEstimate * 100` if 0 on pre-backfill rows
    const rowPaise =
      r.costInrPaise !== 0
        ? r.costInrPaise
        : Math.round((r.costInrEstimate ?? 0) * 100) * (isRefund ? -1 : 1)

    const key = r.templateId ?? '_none'
    const cur = byTemplate.get(key) ?? {
      template_id: r.templateId,
      jobs: 0,
      billable_pages: 0,
      cost_paise: 0,
    }
    cur.jobs += jobDelta
    cur.billable_pages += pages
    cur.cost_paise += rowPaise
    byTemplate.set(key, cur)

    totalJobs += jobDelta
    totalBillablePages += pages
    totalCostPaise += rowPaise
  }

  return {
    from: from?.toISOString() ?? null,
    to: to?.toISOString() ?? null,
    total_jobs: Math.max(0, totalJobs),
    total_billable_pages: Math.max(0, totalBillablePages),
    total_cost_paise: Math.max(0, totalCostPaise),
    total_cost_inr_estimate: paiseToInr(Math.max(0, totalCostPaise)),
    by_template: [...byTemplate.values()].map((t) => ({
      template_id: t.template_id,
      jobs: Math.max(0, t.jobs),
      billable_pages: Math.max(0, t.billable_pages),
      cost_paise: Math.max(0, t.cost_paise),
      cost_inr: paiseToInr(Math.max(0, t.cost_paise)),
    })),
  }
}
