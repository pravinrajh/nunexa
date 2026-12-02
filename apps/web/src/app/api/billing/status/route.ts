import { NextRequest, NextResponse } from 'next/server'
import { isLocalTestBillingAllowed, razorpayConfigured } from '@/backend/billing'
import { db } from '@/backend/db'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { paiseToInr } from '@/backend/ledger'
import { ensurePlansSeeded, listPaidPlans } from '@/backend/plans'
import { getOrgQuotaSnapshot } from '@/backend/quota'
import { requireSession } from '@/backend/session'

export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const session = await requireSession()
  if (!session) {
    return apiErrorResponse({
      code: 'UNAUTHORIZED',
      message: 'Sign in required',
      status: 401,
      requestId,
    })
  }

  try {
    await ensurePlansSeeded()
    const orgId = session.user.organizationId!

    // `getOrgQuotaSnapshot` runs `expireDueEntitlements` atomically first so all subsequent reads see fresh state
    const quota = await getOrgQuotaSnapshot(orgId, session.user.id)

    const [latestSub, creditLots, orders, recentLedger, consumedRows, plans] = await Promise.all([
      db.subscription.findFirst({
        where: { organizationId: orgId, purchaseKind: 'subscription' },
        include: { plan: { include: { limits: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      db.creditLot.findMany({
        where: { organizationId: orgId },
        orderBy: { createdAt: 'desc' },
        take: 25,
      }),
      db.subscription.findMany({
        where: { organizationId: orgId },
        include: { plan: true },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
      db.usageLedger.findMany({
        where: { organizationId: orgId },
        orderBy: { createdAt: 'desc' },
        take: 25,
      }),
      db.usageLedger.findMany({
        where: {
          organizationId: orgId,
          eventType: { in: ['quota_consumed', 'quota_refunded'] },
        },
        select: {
          eventType: true,
          billablePages: true,
          costInrPaise: true,
          costInrEstimate: true,
        },
        take: 5000,
      }),
      listPaidPlans(),
    ])

    let netJobs = 0
    let netBillablePages = 0
    let netCostPaise = 0
    for (const r of consumedRows) {
      const isRefund = r.eventType === 'quota_refunded'
      netJobs += isRefund ? -1 : 1
      netBillablePages += isRefund ? -Math.abs(r.billablePages) : Math.max(0, r.billablePages)
      const paise =
        r.costInrPaise !== 0
          ? r.costInrPaise
          : Math.round((r.costInrEstimate ?? 0) * 100) * (isRefund ? -1 : 1)
      netCostPaise += paise
    }

    return withRequestIdHeader(
      NextResponse.json({
        quota,
        subscription: latestSub
          ? {
              id: latestSub.id,
              plan_code: latestSub.plan.code,
              plan_name: latestSub.plan.name,
              purchase_kind: latestSub.purchaseKind,
              status: latestSub.status,
              pages_remaining: latestSub.pagesRemainingMonth,
              period_start: latestSub.currentPeriodStart,
              period_end: latestSub.currentPeriodEnd,
              canceled_at: latestSub.canceledAt,
            }
          : null,
        credit_lots: creditLots.map((lot) => ({
          id: lot.id,
          lot_type: lot.lotType,
          plan_code: lot.planCode,
          granted_pages: lot.grantedPages,
          remaining_pages: lot.remainingPages,
          reserved_pages: lot.reservedPages,
          consumed_pages: lot.consumedPages,
          status: lot.status,
          starts_at: lot.startsAt,
          expires_at: lot.expiresAt,
          created_at: lot.createdAt,
        })),
        purchase_history: orders.map((o) => ({
          id: o.id,
          order_id: o.razorpayOrderId,
          payment_id: o.razorpayPaymentId,
          plan_code: o.plan.code,
          plan_name: o.plan.name,
          purchase_kind: o.purchaseKind,
          status: o.status,
          amount_paise: o.expectedAmountPaise,
          amount_inr: paiseToInr(o.expectedAmountPaise),
          granted_pages: o.grantedPages,
          period_end: o.currentPeriodEnd,
          created_at: o.createdAt,
        })),
        usage_history: recentLedger.map((entry) => ({
          id: entry.id,
          event_type: entry.eventType,
          job_id: entry.jobId,
          pages_delta: entry.pagesDelta,
          billable_pages: entry.billablePages,
          cost_paise: entry.costInrPaise,
          cost_inr: paiseToInr(entry.costInrPaise),
          funding_source: entry.fundingSource,
          plan_code: entry.planCode,
          model_used: entry.modelUsed,
          created_at: entry.createdAt,
        })),
        plans,
        ledger: {
          jobs: Math.max(0, netJobs),
          billable_pages: Math.max(0, netBillablePages),
          cost_paise: Math.max(0, netCostPaise),
          cost_inr_estimate: paiseToInr(Math.max(0, netCostPaise)),
        },
        razorpay_configured: razorpayConfigured(),
        test_mode: isLocalTestBillingAllowed(),
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/billing/status',
      method: 'GET',
      organizationId: session.user.organizationId,
      userId: session.user.id,
      defaultMessage: 'Unable to load billing status',
    })
  }
}
