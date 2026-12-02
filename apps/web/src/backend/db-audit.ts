export interface DuplicateGroup {
  key: string
  count: number
  rowIds: string[]
}

export interface DuplicateAuditReport {
  usageLedgerDuplicateJobIds: DuplicateGroup[]
  apiKeyDuplicatePrefixes: DuplicateGroup[]
  subscriptionDuplicateOrderIds: DuplicateGroup[]
  subscriptionDuplicatePaymentIds: DuplicateGroup[]
  safeToAddUsageLedgerJobIdUnique: boolean
  safeToAddApiKeyPrefixUnique: boolean
  safeToAddSubscriptionOrderPaymentUnique: boolean
}

export interface AuditDbLike {
  usageLedger: {
    findMany(args: {
      select?: Record<string, boolean>
      orderBy?: unknown
      take?: number
    }): Promise<Array<Record<string, unknown>>>
  }
  apiKey: {
    findMany(args: {
      select?: Record<string, boolean>
      orderBy?: unknown
      take?: number
    }): Promise<Array<Record<string, unknown>>>
  }
  subscription?: {
    findMany(args: {
      select?: Record<string, boolean>
      orderBy?: unknown
      take?: number
    }): Promise<Array<Record<string, unknown>>>
  }
}

/**
 * Inspect existing UsageLedger, ApiKey, and Subscription rows for duplicates
 * before applying any database-level UNIQUE constraint.
 */
export async function inspectConstraintDuplicates(db: AuditDbLike): Promise<DuplicateAuditReport> {
  const usageRows = (await db.usageLedger.findMany({
    select: { id: true, jobId: true, eventType: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
    take: 100000,
  })) as Array<{ id: string; jobId: string | null; eventType?: string }>

  const byJob = new Map<string, string[]>()
  for (const row of usageRows) {
    if (!row.jobId) continue
    if (row.eventType && row.eventType !== 'quota_consumed') continue
    const list = byJob.get(row.jobId) ?? []
    list.push(row.id)
    byJob.set(row.jobId, list)
  }
  const usageLedgerDuplicateJobIds: DuplicateGroup[] = []
  for (const [key, rowIds] of byJob.entries()) {
    if (rowIds.length > 1) {
      usageLedgerDuplicateJobIds.push({ key, count: rowIds.length, rowIds })
    }
  }

  const keyRows = (await db.apiKey.findMany({
    select: { id: true, keyPrefix: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
    take: 100000,
  })) as Array<{ id: string; keyPrefix: string }>

  const byPrefix = new Map<string, string[]>()
  for (const row of keyRows) {
    const list = byPrefix.get(row.keyPrefix) ?? []
    list.push(row.id)
    byPrefix.set(row.keyPrefix, list)
  }
  const apiKeyDuplicatePrefixes: DuplicateGroup[] = []
  for (const [key, rowIds] of byPrefix.entries()) {
    if (rowIds.length > 1) {
      apiKeyDuplicatePrefixes.push({ key, count: rowIds.length, rowIds })
    }
  }

  const subscriptionDuplicateOrderIds: DuplicateGroup[] = []
  const subscriptionDuplicatePaymentIds: DuplicateGroup[] = []

  if (db.subscription) {
    const subRows = (await db.subscription.findMany({
      select: { id: true, razorpayOrderId: true, razorpayPaymentId: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
      take: 100000,
    })) as Array<{
      id: string
      razorpayOrderId?: string | null
      razorpayPaymentId?: string | null
    }>

    const byOrder = new Map<string, string[]>()
    const byPayment = new Map<string, string[]>()
    for (const s of subRows) {
      if (s.razorpayOrderId) {
        const list = byOrder.get(s.razorpayOrderId) ?? []
        list.push(s.id)
        byOrder.set(s.razorpayOrderId, list)
      }
      if (s.razorpayPaymentId) {
        const list = byPayment.get(s.razorpayPaymentId) ?? []
        list.push(s.id)
        byPayment.set(s.razorpayPaymentId, list)
      }
    }
    for (const [key, rowIds] of byOrder.entries()) {
      if (rowIds.length > 1) {
        subscriptionDuplicateOrderIds.push({ key, count: rowIds.length, rowIds })
      }
    }
    for (const [key, rowIds] of byPayment.entries()) {
      if (rowIds.length > 1) {
        subscriptionDuplicatePaymentIds.push({ key, count: rowIds.length, rowIds })
      }
    }
  }

  return {
    usageLedgerDuplicateJobIds,
    apiKeyDuplicatePrefixes,
    subscriptionDuplicateOrderIds,
    subscriptionDuplicatePaymentIds,
    safeToAddUsageLedgerJobIdUnique: usageLedgerDuplicateJobIds.length === 0,
    safeToAddApiKeyPrefixUnique: apiKeyDuplicatePrefixes.length === 0,
    safeToAddSubscriptionOrderPaymentUnique:
      subscriptionDuplicateOrderIds.length === 0 &&
      subscriptionDuplicatePaymentIds.length === 0,
  }
}
