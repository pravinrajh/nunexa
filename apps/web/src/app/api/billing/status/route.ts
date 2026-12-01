import { NextResponse } from 'next/server'
import { requireSession } from '@/backend/session'
import { getActiveSubscription, razorpayConfigured } from '@/backend/billing'
import { getOrgQuotaSnapshot } from '@/backend/quota'
import { ensurePlansSeeded, listPaidPlans } from '@/backend/plans'
import { db } from '@/backend/db'

export async function GET() {
  const session = await requireSession()
  if (!session) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' } }, { status: 401 })
  }
  await ensurePlansSeeded()
  const orgId = session.user.organizationId!
  const [quota, sub, plans, ledgerAgg] = await Promise.all([
    getOrgQuotaSnapshot(orgId, session.user.id),
    getActiveSubscription(orgId),
    listPaidPlans(),
    db.usageLedger.aggregate({
      where: { organizationId: orgId },
      _sum: { billablePages: true, costInrEstimate: true },
      _count: true,
    }),
  ])

  return NextResponse.json({
    quota,
    subscription: sub
      ? {
          id: sub.id,
          plan_code: sub.plan.code,
          plan_name: sub.plan.name,
          status: sub.status,
          pages_remaining: sub.pagesRemainingMonth,
          period_end: sub.currentPeriodEnd,
        }
      : null,
    plans,
    ledger: {
      jobs: ledgerAgg._count,
      billable_pages: ledgerAgg._sum.billablePages ?? 0,
      cost_inr_estimate: ledgerAgg._sum.costInrEstimate ?? 0,
    },
    razorpay_configured: razorpayConfigured(),
    test_mode: !razorpayConfigured(),
  })
}
