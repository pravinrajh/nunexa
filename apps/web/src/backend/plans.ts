import { db } from '@/backend/db'

export type PlanType = 'free' | 'subscription' | 'page_pack'

export interface PlanDefinition {
  code: string
  name: string
  planType: PlanType
  billingPeriodDays: number | null
  creditValidityDays: number | null
  maxPagesPerJob: number
  maxFileBytes: number
  maxJobsLifetime: number | null
  maxPagesMonth: number | null
  cameraPageMultiplier: number
  priceInrPaise: number
  pagesGranted: number
}

export const PLAN_DEFS: readonly PlanDefinition[] = [
  {
    code: 'guest',
    name: 'Guest',
    planType: 'free',
    billingPeriodDays: null,
    creditValidityDays: null,
    maxPagesPerJob: 5,
    maxFileBytes: 10 * 1024 * 1024,
    maxJobsLifetime: 1,
    maxPagesMonth: null,
    cameraPageMultiplier: 1.5,
    priceInrPaise: 0,
    pagesGranted: 0,
  },
  {
    code: 'free',
    name: 'Free',
    planType: 'free',
    billingPeriodDays: null,
    creditValidityDays: null,
    maxPagesPerJob: 10,
    maxFileBytes: 10 * 1024 * 1024,
    maxJobsLifetime: 7,
    maxPagesMonth: null,
    cameraPageMultiplier: 1.5,
    priceInrPaise: 0,
    pagesGranted: 0,
  },
  {
    code: 'starter',
    name: 'Starter',
    planType: 'subscription',
    billingPeriodDays: 30,
    creditValidityDays: 30,
    maxPagesPerJob: 50,
    maxFileBytes: 20 * 1024 * 1024,
    maxJobsLifetime: null,
    maxPagesMonth: 100,
    cameraPageMultiplier: 1.5,
    priceInrPaise: 49900, // ₹499
    pagesGranted: 100,
  },
  {
    code: 'pro',
    name: 'Pro',
    planType: 'subscription',
    billingPeriodDays: 30,
    creditValidityDays: 30,
    maxPagesPerJob: 100,
    maxFileBytes: 50 * 1024 * 1024,
    maxJobsLifetime: null,
    maxPagesMonth: 1000,
    cameraPageMultiplier: 1.5,
    priceInrPaise: 199900, // ₹1,999
    pagesGranted: 1000,
  },
  {
    code: 'b2b',
    name: 'B2B',
    planType: 'subscription',
    billingPeriodDays: 30,
    creditValidityDays: 30,
    maxPagesPerJob: 200,
    maxFileBytes: 50 * 1024 * 1024,
    maxJobsLifetime: null,
    maxPagesMonth: 5000,
    cameraPageMultiplier: 1.5,
    priceInrPaise: 999900, // ₹9,999
    pagesGranted: 5000,
  },
  {
    code: 'pack_100',
    name: 'Page Pack 100',
    planType: 'page_pack',
    billingPeriodDays: null,
    creditValidityDays: null, // Non-expiring prepaid page credits
    maxPagesPerJob: 50,
    maxFileBytes: 20 * 1024 * 1024,
    maxJobsLifetime: null,
    maxPagesMonth: null,
    cameraPageMultiplier: 1.5,
    priceInrPaise: 49900, // ₹499
    pagesGranted: 100,
  },
  {
    code: 'pack_500',
    name: 'Page Pack 500',
    planType: 'page_pack',
    billingPeriodDays: null,
    creditValidityDays: null,
    maxPagesPerJob: 100,
    maxFileBytes: 50 * 1024 * 1024,
    maxJobsLifetime: null,
    maxPagesMonth: null,
    cameraPageMultiplier: 1.5,
    priceInrPaise: 149900, // ₹1,499
    pagesGranted: 500,
  },
  {
    code: 'pack_2500',
    name: 'B2B Page Pack 2500',
    planType: 'page_pack',
    billingPeriodDays: null,
    creditValidityDays: null,
    maxPagesPerJob: 200,
    maxFileBytes: 50 * 1024 * 1024,
    maxJobsLifetime: null,
    maxPagesMonth: null,
    cameraPageMultiplier: 1.5,
    priceInrPaise: 599900, // ₹5,999
    pagesGranted: 2500,
  },
] as const

const PLAN_BY_CODE = new Map<string, PlanDefinition>(PLAN_DEFS.map((p) => [p.code, p]))

export function getStaticPlanDef(code: string): PlanDefinition | undefined {
  return PLAN_BY_CODE.get(code)
}

export async function ensurePlansSeeded() {
  const existingCount = await db.plan.count()
  if (existingCount >= PLAN_DEFS.length) {
    // Fast path when all plans exist; still check that limits aren't missing if partial seed happened
    const limitsCount = await db.planLimit.count()
    if (limitsCount >= PLAN_DEFS.length) return
  }

  for (const def of PLAN_DEFS) {
    const existing = await db.plan.findUnique({ where: { code: def.code }, include: { limits: true } })
    if (existing?.limits) {
      if (
        existing.planType !== def.planType ||
        existing.billingPeriodDays !== def.billingPeriodDays
      ) {
        await db.plan.update({
          where: { id: existing.id },
          data: {
            planType: def.planType,
            billingPeriodDays: def.billingPeriodDays,
          },
        })
      }
      continue
    }
    if (existing && !existing.limits) {
      try {
        await db.planLimit.create({
          data: {
            planId: existing.id,
            maxPagesPerJob: def.maxPagesPerJob,
            maxFileBytes: def.maxFileBytes,
            maxJobsLifetime: def.maxJobsLifetime,
            maxPagesMonth: def.maxPagesMonth,
            cameraPageMultiplier: def.cameraPageMultiplier,
            priceInrPaise: def.priceInrPaise,
            pagesGranted: def.pagesGranted,
            creditValidityDays: def.creditValidityDays,
          },
        })
      } catch (err) {
        // Concurrent seeders may race on PlanLimit uniqueness — safe to ignore.
        if ((err as { code?: string })?.code !== 'P2002') throw err
      }
      continue
    }
    try {
      await db.plan.create({
        data: {
          code: def.code,
          name: def.name,
          planType: def.planType,
          billingPeriodDays: def.billingPeriodDays,
          limits: {
            create: {
              maxPagesPerJob: def.maxPagesPerJob,
              maxFileBytes: def.maxFileBytes,
              maxJobsLifetime: def.maxJobsLifetime,
              maxPagesMonth: def.maxPagesMonth,
              cameraPageMultiplier: def.cameraPageMultiplier,
              priceInrPaise: def.priceInrPaise,
              pagesGranted: def.pagesGranted,
              creditValidityDays: def.creditValidityDays,
            },
          },
        },
      })
    } catch (err) {
      // Concurrent reserveQuotaForJob / checkout callers may race on Plan.code uniqueness.
      if ((err as { code?: string })?.code !== 'P2002') throw err
    }
  }
}

export async function getPlanByCode(code: string) {
  await ensurePlansSeeded()
  return db.plan.findUnique({
    where: { code },
    include: { limits: true },
  })
}

export async function listPaidPlans() {
  await ensurePlansSeeded()
  const plans = await db.plan.findMany({
    where: {
      code: { in: ['starter', 'pro', 'b2b', 'pack_100', 'pack_500', 'pack_2500'] },
    },
    include: { limits: true },
    orderBy: { code: 'asc' },
  })
  return plans.map((p) => {
    const paise = p.limits?.priceInrPaise ?? 0
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      plan_type: p.planType,
      billing_period_days: p.billingPeriodDays ?? null,
      price_paise: paise,
      price_inr: Number((paise / 100).toFixed(2)),
      pages_granted: p.limits?.pagesGranted ?? 0,
      max_pages_per_job: p.limits?.maxPagesPerJob ?? 10,
      max_file_bytes: p.limits?.maxFileBytes ?? 10 * 1024 * 1024,
      max_pages_month: p.limits?.maxPagesMonth ?? null,
    }
  })
}
