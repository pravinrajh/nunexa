import { db as defaultDb } from '@/backend/db'
import { grantCreditLot } from '@/backend/entitlements'
import { appendLedgerEntry, reconstructOrgBalanceFromLedger } from '@/backend/ledger'
import { commitQuotaReservation, releaseQuotaReservation } from '@/backend/quota'

export type AnomalyType =
  | 'paid_order_without_entitlement'
  | 'unverified_paid_entitlement'
  | 'duplicate_payment_reference'
  | 'negative_balance'
  | 'duplicate_quota_consumption'
  | 'stale_reservation'
  | 'completed_job_without_consumption'
  | 'failed_job_with_unreleased_reservation'
  | 'ledger_balance_mismatch'

export interface FinancialAnomaly {
  type: AnomalyType
  severity: 'critical' | 'high' | 'medium'
  organizationId: string | null
  resourceType: string
  resourceId: string
  repairable: boolean
  details: Record<string, unknown>
}

export interface RepairActionRecord {
  anomalyType: AnomalyType
  resourceId: string
  organizationId: string | null
  action: string
  outcome: 'repaired' | 'skipped'
  details?: Record<string, unknown>
}

export interface FinancialReconciliationOptions {
  /** Default false: strictly read-only audit with zero database writes. */
  executeRepair?: boolean
  /** Required when `executeRepair: true`. */
  operatorReason?: string
  actorId?: string | null
  /** Optional filter to restrict repair to specific resource IDs. */
  targetResourceIds?: string[]
  staleReservationMinutes?: number
  now?: Date
}

export interface FinancialReconciliationReport {
  mode: 'read_only' | 'repair'
  checkedAt: string
  clean: boolean
  summary: {
    totalAnomalies: number
    byType: Record<AnomalyType, number>
    repairsExecuted: number
  }
  anomalies: FinancialAnomaly[]
  repairs: RepairActionRecord[]
}

const ALL_ANOMALY_TYPES: AnomalyType[] = [
  'paid_order_without_entitlement',
  'unverified_paid_entitlement',
  'duplicate_payment_reference',
  'negative_balance',
  'duplicate_quota_consumption',
  'stale_reservation',
  'completed_job_without_consumption',
  'failed_job_with_unreleased_reservation',
  'ledger_balance_mismatch',
]

/**
 * Run a comprehensive financial reconciliation audit across orders, entitlements, reservations, jobs, and ledgers.
 *
 * Read-only by default (`executeRepair: false`).
 * Explicit repair (`executeRepair: true`) requires `operatorReason`, validates target records,
 * and uses only safe state transitions + compensating ledger entries + AuditLog records.
 */
export async function runFinancialReconciliation(
  opts: FinancialReconciliationOptions = {},
  dbClient: typeof defaultDb = defaultDb,
): Promise<FinancialReconciliationReport> {
  const executeRepair = Boolean(opts.executeRepair)
  if (executeRepair && (!opts.operatorReason || !opts.operatorReason.trim())) {
    throw Object.assign(
      new Error('operatorReason is required when executeRepair is true'),
      { code: 'VALIDATION' },
    )
  }

  const now = opts.now ?? new Date()
  const staleMins = Math.max(5, opts.staleReservationMinutes ?? 45)
  const staleCutoff = new Date(now.getTime() - staleMins * 60_000)
  const targetFilter = opts.targetResourceIds ? new Set(opts.targetResourceIds) : null

  const anomalies: FinancialAnomaly[] = []

  const [subs, lots, reservations, jobs, ledgers, orgs, users, guests] = await Promise.all([
    dbClient.subscription.findMany({
      include: { plan: { include: { limits: true } } },
    }),
    dbClient.creditLot.findMany(),
    dbClient.quotaReservation.findMany(),
    dbClient.job.findMany(),
    dbClient.usageLedger.findMany({ orderBy: { createdAt: 'asc' } }),
    dbClient.organization.findMany(),
    dbClient.user.findMany(),
    dbClient.guestSession.findMany(),
  ])

  const lotsBySource = new Map<string, typeof lots[number]>()
  for (const lot of lots) {
    lotsBySource.set(`${lot.sourceType}:${lot.sourceId}`, lot)
  }

  // 1) Paid orders (`Subscription` fulfilled) without corresponding `CreditLot`
  for (const sub of subs) {
    const isFulfilled =
      sub.status === 'active' ||
      sub.status === 'superseded' ||
      (sub.status === 'expired' && Boolean(sub.razorpayPaymentId))
    const price = sub.expectedAmountPaise || sub.plan?.limits?.priceInrPaise || 0
    if (isFulfilled && price > 0) {
      const lot = lotsBySource.get(`subscription_order:${sub.id}`)
      if (!lot) {
        anomalies.push({
          type: 'paid_order_without_entitlement',
          severity: 'critical',
          organizationId: sub.organizationId,
          resourceType: 'subscription',
          resourceId: sub.id,
          repairable: Boolean(sub.razorpayPaymentId),
          details: {
            orderId: sub.razorpayOrderId,
            paymentId: sub.razorpayPaymentId,
            planCode: sub.plan?.code ?? null,
            status: sub.status,
            pagesRemainingMonth: sub.pagesRemainingMonth,
          },
        })
      }
    }
  }

  // 2) Paid entitlements (`CreditLot`) without verified payment reference
  for (const lot of lots) {
    if (
      (lot.lotType === 'subscription_monthly' || lot.lotType === 'page_pack') &&
      lot.amountPaidPaise > 0 &&
      !lot.paymentId
    ) {
      anomalies.push({
        type: 'unverified_paid_entitlement',
        severity: 'critical',
        organizationId: lot.organizationId,
        resourceType: 'credit_lot',
        resourceId: lot.id,
        repairable: false,
        details: {
          lotType: lot.lotType,
          planCode: lot.planCode,
          grantedPages: lot.grantedPages,
          amountPaidPaise: lot.amountPaidPaise,
          sourceType: lot.sourceType,
          sourceId: lot.sourceId,
        },
      })
    }
  }

  // 3) Duplicate payment references across Subscriptions or CreditLots
  const subsByPayment = new Map<string, string[]>()
  for (const sub of subs) {
    if (!sub.razorpayPaymentId) continue
    const list = subsByPayment.get(sub.razorpayPaymentId) ?? []
    list.push(sub.id)
    subsByPayment.set(sub.razorpayPaymentId, list)
  }
  for (const [paymentId, subIds] of subsByPayment.entries()) {
    if (subIds.length > 1) {
      anomalies.push({
        type: 'duplicate_payment_reference',
        severity: 'critical',
        organizationId: null,
        resourceType: 'payment',
        resourceId: paymentId,
        repairable: false,
        details: { scope: 'subscription', subscriptionIds: subIds },
      })
    }
  }

  const lotsByPayment = new Map<string, string[]>()
  for (const lot of lots) {
    if (!lot.paymentId) continue
    const list = lotsByPayment.get(lot.paymentId) ?? []
    list.push(lot.id)
    lotsByPayment.set(lot.paymentId, list)
  }
  for (const [paymentId, lotIds] of lotsByPayment.entries()) {
    if (lotIds.length > 1) {
      anomalies.push({
        type: 'duplicate_payment_reference',
        severity: 'critical',
        organizationId: null,
        resourceType: 'payment',
        resourceId: paymentId,
        repairable: false,
        details: { scope: 'credit_lot', creditLotIds: lotIds },
      })
    }
  }

  // 4) Negative balances across any financial entity
  for (const lot of lots) {
    if (lot.remainingPages < 0 || lot.reservedPages < 0 || lot.consumedPages < 0) {
      anomalies.push({
        type: 'negative_balance',
        severity: 'critical',
        organizationId: lot.organizationId,
        resourceType: 'credit_lot',
        resourceId: lot.id,
        repairable: false,
        details: {
          remainingPages: lot.remainingPages,
          reservedPages: lot.reservedPages,
          consumedPages: lot.consumedPages,
        },
      })
    }
  }
  for (const sub of subs) {
    if (sub.pagesRemainingMonth < 0) {
      anomalies.push({
        type: 'negative_balance',
        severity: 'critical',
        organizationId: sub.organizationId,
        resourceType: 'subscription',
        resourceId: sub.id,
        repairable: false,
        details: { pagesRemainingMonth: sub.pagesRemainingMonth },
      })
    }
  }
  for (const org of orgs) {
    if (org.freeJobsUsed < 0 || org.freeJobsReserved < 0) {
      anomalies.push({
        type: 'negative_balance',
        severity: 'high',
        organizationId: org.id,
        resourceType: 'organization',
        resourceId: org.id,
        repairable: false,
        details: { freeJobsUsed: org.freeJobsUsed, freeJobsReserved: org.freeJobsReserved },
      })
    }
  }
  for (const u of users) {
    if (u.freeJobsUsed < 0) {
      anomalies.push({
        type: 'negative_balance',
        severity: 'high',
        organizationId: null,
        resourceType: 'user',
        resourceId: u.id,
        repairable: false,
        details: { freeJobsUsed: u.freeJobsUsed },
      })
    }
  }
  for (const g of guests) {
    if (g.usedJobs < 0 || g.reservedJobs < 0) {
      anomalies.push({
        type: 'negative_balance',
        severity: 'medium',
        organizationId: null,
        resourceType: 'guest_session',
        resourceId: g.id,
        repairable: false,
        details: { usedJobs: g.usedJobs, reservedJobs: g.reservedJobs },
      })
    }
  }

  // 5) Duplicate quota consumption per jobId
  const netConsumedCountByJob = new Map<string, { count: number; orgId: string | null; ids: string[] }>()
  for (const l of ledgers) {
    if (!l.jobId) continue
    if (l.eventType === 'quota_consumed') {
      const cur = netConsumedCountByJob.get(l.jobId) ?? {
        count: 0,
        orgId: l.organizationId,
        ids: [],
      }
      cur.count += 1
      cur.ids.push(l.id)
      netConsumedCountByJob.set(l.jobId, cur)
    } else if (l.eventType === 'quota_refunded') {
      const cur = netConsumedCountByJob.get(l.jobId)
      if (cur) cur.count -= 1
    }
  }
  for (const [jobId, info] of netConsumedCountByJob.entries()) {
    if (info.count > 1) {
      anomalies.push({
        type: 'duplicate_quota_consumption',
        severity: 'critical',
        organizationId: info.orgId,
        resourceType: 'job',
        resourceId: jobId,
        repairable: false,
        details: { netConsumedCount: info.count, ledgerIds: info.ids },
      })
    }
  }

  const jobsById = new Map(jobs.map((j) => [j.id, j]))
  const resByJobId = new Map(reservations.map((r) => [r.jobId, r]))

  // 6) Stale reservations & 8) Terminal failed/canceled jobs with unreleased reservations
  for (const res of reservations) {
    if (res.status !== 'reserved') continue
    const job = jobsById.get(res.jobId)
    if (job && (job.status === 'failed' || job.status === 'canceled')) {
      anomalies.push({
        type: 'failed_job_with_unreleased_reservation',
        severity: 'high',
        organizationId: res.organizationId,
        resourceType: 'quota_reservation',
        resourceId: res.id,
        repairable: true,
        details: {
          jobId: res.jobId,
          jobStatus: job.status,
          reservedPages: res.reservedPages,
          fundingSource: res.fundingSource,
        },
      })
      continue
    }

    if (res.createdAt <= staleCutoff) {
      // Age alone makes a reservation stale — including long-stuck queued/processing jobs.
      // Auto-repair is safe because the reservation cutoff already exceeds the expected processing window.
      anomalies.push({
        type: 'stale_reservation',
        severity: 'high',
        organizationId: res.organizationId,
        resourceType: 'quota_reservation',
        resourceId: res.id,
        repairable: true,
        details: {
          jobId: res.jobId,
          jobStatus: job?.status ?? 'missing',
          reservedPages: res.reservedPages,
          createdAt: res.createdAt.toISOString(),
        },
      })
    }
  }

  // 7) Completed jobs without corresponding consumption ledger record
  const consumedJobIds = new Set(
    ledgers.filter((l) => l.eventType === 'quota_consumed' && l.jobId).map((l) => l.jobId!),
  )
  for (const job of jobs) {
    if (job.status !== 'completed') continue
    // Legacy guest jobs with non-existent GuestSession are exempt from FK-constrained ledger rows
    const isOrphanLegacyGuest =
      Boolean(job.guestSessionId && !job.userId) &&
      !guests.some((g) => g.id === job.guestSessionId)
    if (isOrphanLegacyGuest) continue

    if (!consumedJobIds.has(job.id)) {
      const res = resByJobId.get(job.id)
      anomalies.push({
        type: 'completed_job_without_consumption',
        severity: 'high',
        organizationId: job.organizationId,
        resourceType: 'job',
        resourceId: job.id,
        repairable: Boolean(res && res.status === 'reserved') || Boolean(job.organizationId),
        details: {
          billablePages: job.billablePages ?? job.pageCount ?? 1,
          reservationStatus: res?.status ?? 'missing',
        },
      })
    }
  }

  // 9) Ledger totals vs active CreditLot balances per Organization
  for (const org of orgs) {
    const activeOrgLots = lots.filter(
      (l) =>
        l.organizationId === org.id &&
        l.status === 'active' &&
        (!l.expiresAt || l.expiresAt > now),
    )
    const lotAvailableSum = activeOrgLots.reduce((s, l) => s + Math.max(0, l.remainingPages), 0)
    const reconstructed = await reconstructOrgBalanceFromLedger(dbClient, org.id)

    if (lotAvailableSum !== reconstructed.reconstructedAvailablePaidPages) {
      anomalies.push({
        type: 'ledger_balance_mismatch',
        severity: 'critical',
        organizationId: org.id,
        resourceType: 'organization',
        resourceId: org.id,
        repairable: true,
        details: {
          creditLotsRemainingPages: lotAvailableSum,
          ledgerReconstructedPages: reconstructed.reconstructedAvailablePaidPages,
          driftPages: lotAvailableSum - reconstructed.reconstructedAvailablePaidPages,
        },
      })
    }
  }

  const repairs: RepairActionRecord[] = []

  // Explicit Repair Execution (never runs when executeRepair is false!)
  if (executeRepair && anomalies.length > 0) {
    const reason = opts.operatorReason!.trim()

    for (const anomaly of anomalies) {
      if (!anomaly.repairable) continue
      if (targetFilter && !targetFilter.has(anomaly.resourceId)) {
        repairs.push({
          anomalyType: anomaly.type,
          resourceId: anomaly.resourceId,
          organizationId: anomaly.organizationId,
          action: 'filtered_out',
          outcome: 'skipped',
        })
        continue
      }

      if (
        anomaly.type === 'failed_job_with_unreleased_reservation' ||
        anomaly.type === 'stale_reservation'
      ) {
        const jobId = String(anomaly.details.jobId)
        const rel = await releaseQuotaReservation({
          jobId,
          reason: `RECONCILIATION_REPAIR:${reason}`,
        })
        if (anomaly.organizationId) {
          await dbClient.auditLog.create({
            data: {
              organizationId: anomaly.organizationId,
              actorId: opts.actorId ?? null,
              actorType: opts.actorId ? 'user' : 'system',
              action: 'billing.reconciliation_repair',
              resourceType: anomaly.resourceType,
              resourceId: anomaly.resourceId,
              metadataJson: JSON.stringify({
                anomalyType: anomaly.type,
                jobId,
                operatorReason: reason,
                alreadyReleased: rel.alreadyReleased,
              }),
            },
          })
        }
        repairs.push({
          anomalyType: anomaly.type,
          resourceId: anomaly.resourceId,
          organizationId: anomaly.organizationId,
          action: 'release_quota_reservation',
          outcome: rel.alreadyReleased ? 'skipped' : 'repaired',
        })
      } else if (anomaly.type === 'paid_order_without_entitlement') {
        const sub = await dbClient.subscription.findUnique({
          where: { id: anomaly.resourceId },
          include: { plan: { include: { limits: true } } },
        })
        if (sub && sub.razorpayPaymentId) {
          await dbClient.$transaction(async (tx) => {
            const planCode = sub.plan?.code || 'starter'
            const pages = Math.max(
              0,
              sub.pagesRemainingMonth > 0
                ? sub.pagesRemainingMonth
                : sub.grantedPages || sub.plan?.limits?.pagesGranted || 0,
            )
            const lotType =
              sub.purchaseKind === 'page_pack' ? 'page_pack' : 'subscription_monthly'
            await grantCreditLot(tx, {
              organizationId: sub.organizationId,
              lotType,
              sourceType: 'subscription_order',
              sourceId: sub.id,
              subscriptionId: sub.id,
              planCode,
              orderId: sub.razorpayOrderId,
              paymentId: sub.razorpayPaymentId,
              amountPaidPaise:
                sub.expectedAmountPaise || sub.plan?.limits?.priceInrPaise || 0,
              grantedPages: pages > 0 ? pages : sub.grantedPages || 100,
              startsAt: sub.currentPeriodStart ?? sub.createdAt,
              expiresAt: sub.purchaseKind === 'page_pack' ? null : sub.currentPeriodEnd,
              metadata: { repairedByReconciliation: true, operatorReason: reason },
            })
            await tx.auditLog.create({
              data: {
                organizationId: sub.organizationId,
                actorId: opts.actorId ?? null,
                actorType: opts.actorId ? 'user' : 'system',
                action: 'billing.reconciliation_repair',
                resourceType: 'subscription',
                resourceId: sub.id,
                metadataJson: JSON.stringify({
                  anomalyType: anomaly.type,
                  pagesGranted: pages > 0 ? pages : sub.grantedPages || 100,
                  operatorReason: reason,
                }),
              },
            })
          })
          repairs.push({
            anomalyType: anomaly.type,
            resourceId: anomaly.resourceId,
            organizationId: anomaly.organizationId,
            action: 'grant_missing_credit_lot',
            outcome: 'repaired',
          })
        } else {
          repairs.push({
            anomalyType: anomaly.type,
            resourceId: anomaly.resourceId,
            organizationId: anomaly.organizationId,
            action: 'grant_missing_credit_lot',
            outcome: 'skipped',
            details: { reason: 'subscription_missing_or_unpaid' },
          })
        }
      } else if (anomaly.type === 'completed_job_without_consumption') {
        const job = await dbClient.job.findUnique({ where: { id: anomaly.resourceId } })
        if (job) {
          await commitQuotaReservation({
            jobId: job.id,
            billablePages: job.billablePages ?? job.pageCount ?? 1,
            modelUsed: job.llmModelUsed,
            usedFallback: job.usedFallback,
            templateId: job.templateId,
          })
          if (job.organizationId) {
            await dbClient.auditLog.create({
              data: {
                organizationId: job.organizationId,
                actorId: opts.actorId ?? null,
                actorType: opts.actorId ? 'user' : 'system',
                action: 'billing.reconciliation_repair',
                resourceType: 'job',
                resourceId: job.id,
                metadataJson: JSON.stringify({
                  anomalyType: anomaly.type,
                  operatorReason: reason,
                }),
              },
            })
          }
          repairs.push({
            anomalyType: anomaly.type,
            resourceId: anomaly.resourceId,
            organizationId: anomaly.organizationId,
            action: 'commit_missing_consumption',
            outcome: 'repaired',
          })
        }
      } else if (anomaly.type === 'ledger_balance_mismatch' && anomaly.organizationId) {
        const orgId = anomaly.organizationId
        await dbClient.$transaction(async (tx) => {
          const activeOrgLots = await tx.creditLot.findMany({
            where: {
              organizationId: orgId,
              status: 'active',
              OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            },
          })
          const lotSum = activeOrgLots.reduce((s, l) => s + Math.max(0, l.remainingPages), 0)
          const recon = await reconstructOrgBalanceFromLedger(tx, orgId)
          const delta = lotSum - recon.reconstructedAvailablePaidPages
          if (delta !== 0) {
            await appendLedgerEntry(tx, {
              idempotencyKey: `recon_adj:${orgId}:${recon.reconstructedAvailablePaidPages}_to_${lotSum}`,
              eventType: 'reconciliation_adjustment',
              organizationId: orgId,
              pagesDelta: delta,
              billablePages: 0,
              fundingSource: 'reconciliation',
              tierMixJson: JSON.stringify({ operatorReason: reason }),
            })
            await tx.auditLog.create({
              data: {
                organizationId: orgId,
                actorId: opts.actorId ?? null,
                actorType: opts.actorId ? 'user' : 'system',
                action: 'billing.reconciliation_repair',
                resourceType: 'organization',
                resourceId: orgId,
                metadataJson: JSON.stringify({
                  anomalyType: anomaly.type,
                  pagesDelta: delta,
                  operatorReason: reason,
                }),
              },
            })
            repairs.push({
              anomalyType: anomaly.type,
              resourceId: orgId,
              organizationId: orgId,
              action: 'append_compensating_ledger_adjustment',
              outcome: 'repaired',
              details: { pagesDelta: delta },
            })
          }
        })
      }
    }
  }

  const byType = Object.fromEntries(ALL_ANOMALY_TYPES.map((t) => [t, 0])) as Record<
    AnomalyType,
    number
  >
  for (const a of anomalies) {
    byType[a.type] += 1
  }

  return {
    mode: executeRepair ? 'repair' : 'read_only',
    checkedAt: now.toISOString(),
    clean: anomalies.length === 0,
    summary: {
      totalAnomalies: anomalies.length,
      byType,
      repairsExecuted: repairs.filter((r) => r.outcome === 'repaired').length,
    },
    anomalies,
    repairs,
  }
}
