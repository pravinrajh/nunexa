import { db } from '@/backend/db'

export async function recordUsage(opts: {
  organizationId: string
  userId?: string | null
  templateId?: string | null
  jobId: string
  billablePages?: number | null
  modelUsed?: string | null
  tierMixJson?: string | null
}) {
  return db.usageLedger.create({
    data: {
      organizationId: opts.organizationId,
      userId: opts.userId ?? null,
      templateId: opts.templateId ?? null,
      jobId: opts.jobId,
      billablePages: opts.billablePages ?? 1,
      modelUsed: opts.modelUsed ?? null,
      tierMixJson: opts.tierMixJson ?? null,
      costInrEstimate: null,
    },
  })
}

export async function usageByTemplate(
  organizationId: string,
  from?: Date,
  to?: Date,
) {
  const where: {
    organizationId: string
    createdAt?: { gte?: Date; lte?: Date }
  } = { organizationId }
  if (from || to) {
    where.createdAt = {}
    if (from) where.createdAt.gte = from
    if (to) where.createdAt.lte = to
  }

  const rows = await db.usageLedger.findMany({ where, orderBy: { createdAt: 'desc' }, take: 5000 })
  const byTemplate = new Map<
    string,
    { template_id: string | null; jobs: number; billable_pages: number }
  >()
  for (const r of rows) {
    const key = r.templateId ?? '_none'
    const cur = byTemplate.get(key) ?? {
      template_id: r.templateId,
      jobs: 0,
      billable_pages: 0,
    }
    cur.jobs += 1
    cur.billable_pages += r.billablePages
    byTemplate.set(key, cur)
  }
  return {
    from: from?.toISOString() ?? null,
    to: to?.toISOString() ?? null,
    total_jobs: rows.length,
    total_billable_pages: rows.reduce((a, r) => a + r.billablePages, 0),
    by_template: [...byTemplate.values()],
  }
}
