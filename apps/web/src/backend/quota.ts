import { cookies } from 'next/headers'
import { createHash, randomUUID } from 'crypto'
import { db } from '@/backend/db'
import { getActiveSubscription } from '@/backend/billing'
import { getPlanByCode } from '@/backend/plans'

const FREE_LIFETIME = 7
const GUEST_MAX = 1
const COOKIE = 'nunexa_guest'

export type QuotaSnapshot = {
  plan_code: string
  mode: 'guest' | 'free_lifetime' | 'paid_pages'
  free_used?: number
  free_limit?: number
  pages_remaining?: number
  pages_month_cap?: number | null
  checkout_required: boolean
}

export async function getOrgQuotaSnapshot(
  organizationId: string | null | undefined,
  userId?: string | null,
): Promise<QuotaSnapshot> {
  if (organizationId) {
    const sub = await getActiveSubscription(organizationId)
    if (sub && sub.pagesRemainingMonth > 0) {
      return {
        plan_code: sub.plan.code,
        mode: 'paid_pages',
        pages_remaining: sub.pagesRemainingMonth,
        pages_month_cap: sub.plan.limits?.maxPagesMonth ?? null,
        checkout_required: false,
      }
    }
  }

  if (userId) {
    const user = await db.user.findUnique({ where: { id: userId } })
    const freePlan = await getPlanByCode('free')
    const limit = freePlan?.limits?.maxJobsLifetime ?? FREE_LIFETIME
    const used = user?.freeJobsUsed ?? 0
    return {
      plan_code: 'free',
      mode: 'free_lifetime',
      free_used: used,
      free_limit: limit,
      checkout_required: used >= limit,
    }
  }

  return {
    plan_code: 'guest',
    mode: 'guest',
    free_used: 0,
    free_limit: GUEST_MAX,
    checkout_required: false,
  }
}

export async function assertAuthQuota(userId: string, organizationId?: string | null) {
  const user = await db.user.findUnique({ where: { id: userId } })
  if (!user) throw Object.assign(new Error('User not found'), { code: 'UNAUTHORIZED' })

  if (organizationId) {
    const sub = await getActiveSubscription(organizationId)
    if (sub && sub.pagesRemainingMonth > 0) {
      return { user, subscription: sub, mode: 'paid' as const }
    }
  }

  const freePlan = await getPlanByCode('free')
  const limit = freePlan?.limits?.maxJobsLifetime ?? FREE_LIFETIME
  if (user.freeJobsUsed >= limit) {
    throw Object.assign(
      new Error(
        `Free plan allows ${limit} extractions per account. Upgrade on Settings → Billing to continue.`,
      ),
      { code: 'QUOTA_EXCEEDED', checkout: true },
    )
  }
  return { user, subscription: null, mode: 'free' as const }
}

export async function bumpAuthQuota(userId: string, organizationId?: string | null) {
  if (organizationId) {
    const sub = await getActiveSubscription(organizationId)
    if (sub && sub.pagesRemainingMonth > 0) {
      // Pages deducted when usage is recorded (actual billable_pages known)
      return
    }
  }
  await db.user.update({
    where: { id: userId },
    data: { freeJobsUsed: { increment: 1 } },
  })
}

/** B2B API: paid pages first; else org-level free job cap from UsageLedger. */
export async function assertApiQuota(organizationId: string) {
  const sub = await getActiveSubscription(organizationId)
  if (sub && sub.pagesRemainingMonth > 0) {
    return { mode: 'paid' as const, subscription: sub }
  }
  const freePlan = await getPlanByCode('free')
  const limit = freePlan?.limits?.maxJobsLifetime ?? FREE_LIFETIME
  const used = await db.usageLedger.count({ where: { organizationId } })
  if (used >= limit) {
    throw Object.assign(
      new Error(
        `Free API quota (${limit} jobs) exhausted for this org. Purchase a pack in Settings → Billing.`,
      ),
      { code: 'QUOTA_EXCEEDED', checkout: true },
    )
  }
  return { mode: 'free_api' as const, subscription: null }
}

export async function assertGuestQuota() {
  const jar = await cookies()
  let token = jar.get(COOKIE)?.value
  if (!token) {
    token = randomUUID()
    jar.set(COOKIE, token, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 60 * 60 * 24 * 365 })
  }
  const fingerprint = createHash('sha256').update(token).digest('hex').slice(0, 32)
  let guest = await db.guestSession.findUnique({ where: { deviceFingerprint: fingerprint } })
  if (!guest) {
    guest = await db.guestSession.create({
      data: { deviceFingerprint: fingerprint, usedJobs: 0 },
    })
  }
  const guestPlan = await getPlanByCode('guest')
  const limit = guestPlan?.limits?.maxJobsLifetime ?? GUEST_MAX
  if (guest.usedJobs >= limit) {
    throw Object.assign(
      new Error('Guest limit is 1 free extraction. Sign up for 7 lifetime free jobs.'),
      { code: 'GUEST_QUOTA_EXCEEDED' },
    )
  }
  return guest
}

export async function bumpGuestQuota(guestId: string) {
  await db.guestSession.update({
    where: { id: guestId },
    data: { usedJobs: { increment: 1 }, lastSeenAt: new Date() },
  })
}

export { FREE_LIFETIME, GUEST_MAX }
