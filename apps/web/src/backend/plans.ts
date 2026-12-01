import { db } from '@/backend/db'

export const PLAN_DEFS = [
  {
    code: 'guest',
    name: 'Guest',
    maxPagesPerJob: 5,
    maxFileBytes: 10 * 1024 * 1024,
    maxJobsLifetime: 1,
    maxPagesMonth: null as number | null,
    cameraPageMultiplier: 1.5,
    priceInrPaise: 0,
    pagesGranted: 0,
  },
  {
    code: 'free',
    name: 'Free',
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
    maxPagesPerJob: 200,
    maxFileBytes: 50 * 1024 * 1024,
    maxJobsLifetime: null,
    maxPagesMonth: 5000,
    cameraPageMultiplier: 1.5,
    priceInrPaise: 999900, // ₹9,999
    pagesGranted: 5000,
  },
] as const

export async function ensurePlansSeeded() {
  for (const def of PLAN_DEFS) {
    const existing = await db.plan.findUnique({ where: { code: def.code }, include: { limits: true } })
    if (existing?.limits) continue
    if (existing && !existing.limits) {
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
        },
      })
      continue
    }
    await db.plan.create({
      data: {
        code: def.code,
        name: def.name,
        limits: {
          create: {
            maxPagesPerJob: def.maxPagesPerJob,
            maxFileBytes: def.maxFileBytes,
            maxJobsLifetime: def.maxJobsLifetime,
            maxPagesMonth: def.maxPagesMonth,
            cameraPageMultiplier: def.cameraPageMultiplier,
            priceInrPaise: def.priceInrPaise,
            pagesGranted: def.pagesGranted,
          },
        },
      },
    })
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
    where: { code: { in: ['starter', 'pro', 'b2b'] } },
    include: { limits: true },
    orderBy: { code: 'asc' },
  })
  return plans.map((p) => ({
    id: p.id,
    code: p.code,
    name: p.name,
    price_inr: (p.limits?.priceInrPaise ?? 0) / 100,
    pages_granted: p.limits?.pagesGranted ?? 0,
    max_pages_per_job: p.limits?.maxPagesPerJob ?? 10,
    max_pages_month: p.limits?.maxPagesMonth ?? null,
  }))
}
