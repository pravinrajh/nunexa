import { cookies } from 'next/headers'
import { createHash, randomUUID } from 'crypto'
import { db } from '@/backend/db'
import {
  expireDueEntitlements,
  resolveEffectivePlanLimits,
  sortSpendableCreditLots,
  syncLinkedSubscriptionBalance,
  type CreditAllocation,
} from '@/backend/entitlements'
import {
  appendLedgerEntry,
  estimateCostPaise,
  estimateUnitCostPaise,
  type TxLike,
} from '@/backend/ledger'
import {
  computeBillablePages,
  inspectDocumentPages,
  type CaptureSource,
} from '@/backend/page-counter'
import { ensurePlansSeeded, getPlanByCode, getStaticPlanDef } from '@/backend/plans'

function readPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name]?.trim()
  if (!raw) return fallback
  const n = Number.parseInt(raw, 10)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

const FREE_LIFETIME = readPositiveInt('FREE_LIFETIME_JOBS', 7)
/** Guest trial cap. Override with GUEST_MAX_JOBS in local .env (default 1 in product). */
const GUEST_MAX = readPositiveInt('GUEST_MAX_JOBS', 1)
const COOKIE = 'nunexa_guest'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export { FREE_LIFETIME, GUEST_MAX }

export function hashGuestToken(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 32)
}

export async function getRawGuestCookieToken(): Promise<string | null> {
  try {
    const jar = await cookies()
    const token = jar.get(COOKIE)?.value
    if (!token || !UUID_RE.test(token)) return null
    return token
  } catch {
    return null
  }
}

export async function getGuestSessionFromCookie() {
  const token = await getRawGuestCookieToken()
  if (!token) return null
  const fingerprint = hashGuestToken(token)
  return db.guestSession.findUnique({ where: { deviceFingerprint: fingerprint } })
}

export async function getOrCreateGuestSession() {
  const jar = await cookies()
  let token = jar.get(COOKIE)?.value
  if (!token || !UUID_RE.test(token)) {
    token = randomUUID()
    jar.set(COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NEXTAUTH_URL?.startsWith('https://') ?? false,
      path: '/',
      maxAge: 60 * 60 * 24 * 365,
    })
  }
  const fingerprint = hashGuestToken(token)
  const existing = await db.guestSession.findUnique({ where: { deviceFingerprint: fingerprint } })
  if (existing) return existing

  try {
    return await db.guestSession.create({
      data: { deviceFingerprint: fingerprint, usedJobs: 0, reservedJobs: 0 },
    })
  } catch (err) {
    if ((err as { code?: string })?.code === 'P2002') {
      const raced = await db.guestSession.findUnique({ where: { deviceFingerprint: fingerprint } })
      if (raced) return raced
    }
    throw err
  }
}

export type QuotaSnapshot = {
  plan_code: string
  mode: 'guest' | 'free_lifetime' | 'paid_pages'
  free_used?: number
  free_reserved?: number
  free_limit?: number
  pages_remaining?: number
  subscription_pages_remaining?: number
  pack_pages_remaining?: number
  reserved_pages?: number
  pages_month_cap?: number | null
  subscription_status?: string | null
  checkout_required: boolean
}

export async function getOrgQuotaSnapshot(
  organizationId: string | null | undefined,
  userId?: string | null,
): Promise<QuotaSnapshot> {
  await ensurePlansSeeded()
  const now = new Date()

  if (organizationId) {
    await db.$transaction(async (tx) => {
      await expireDueEntitlements(tx, organizationId, now)
    })

    const [activeLots, latestRecurringSub, org, user, freePlan] = await Promise.all([
      db.creditLot.findMany({
        where: {
          organizationId,
          status: 'active',
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
        orderBy: { createdAt: 'asc' },
      }),
      db.subscription.findFirst({
        where: { organizationId, purchaseKind: 'subscription' },
        include: { plan: { include: { limits: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      db.organization.findUnique({ where: { id: organizationId } }),
      userId ? db.user.findUnique({ where: { id: userId } }) : Promise.resolve(null),
      getPlanByCode('free'),
    ])

    let subscriptionPages = 0
    let packPages = 0
    let reservedPages = 0
    for (const lot of activeLots) {
      reservedPages += Math.max(0, lot.reservedPages)
      if (lot.lotType === 'page_pack') {
        packPages += Math.max(0, lot.remainingPages)
      } else {
        subscriptionPages += Math.max(0, lot.remainingPages)
      }
    }
    const totalPaidRemaining = subscriptionPages + packPages

    const freeLimit = freePlan?.limits?.maxJobsLifetime ?? FREE_LIFETIME
    const freeUsed = Math.max(org?.freeJobsUsed ?? 0, user?.freeJobsUsed ?? 0)
    const freeReserved = org?.freeJobsReserved ?? 0

    if (totalPaidRemaining > 0 || reservedPages > 0) {
      const effectivePlanCode =
        latestRecurringSub?.status === 'active'
          ? latestRecurringSub.plan.code
          : activeLots.find((l) => l.remainingPages > 0)?.planCode ??
            latestRecurringSub?.plan?.code ??
            'starter'

      return {
        plan_code: effectivePlanCode,
        mode: 'paid_pages',
        pages_remaining: totalPaidRemaining,
        subscription_pages_remaining: subscriptionPages,
        pack_pages_remaining: packPages,
        reserved_pages: reservedPages,
        pages_month_cap:
          latestRecurringSub?.status === 'active' && packPages === 0
            ? (latestRecurringSub.plan.limits?.maxPagesMonth ?? null)
            : null,
        free_used: freeUsed,
        free_reserved: freeReserved,
        free_limit: freeLimit,
        subscription_status: latestRecurringSub?.status ?? null,
        checkout_required: false,
      }
    }

    // Check if recurring subscription is expired or past_due
    if (
      latestRecurringSub &&
      (latestRecurringSub.status === 'expired' || latestRecurringSub.status === 'past_due')
    ) {
      return {
        plan_code: latestRecurringSub.plan.code,
        mode: 'paid_pages',
        pages_remaining: 0,
        subscription_pages_remaining: 0,
        pack_pages_remaining: 0,
        reserved_pages: 0,
        pages_month_cap: latestRecurringSub.plan.limits?.maxPagesMonth ?? null,
        free_used: freeUsed,
        free_reserved: freeReserved,
        free_limit: freeLimit,
        subscription_status: latestRecurringSub.status,
        checkout_required: true,
      }
    }

    return {
      plan_code: 'free',
      mode: 'free_lifetime',
      free_used: freeUsed,
      free_reserved: freeReserved,
      free_limit: freeLimit,
      pages_remaining: 0,
      subscription_pages_remaining: 0,
      pack_pages_remaining: 0,
      reserved_pages: 0,
      subscription_status: latestRecurringSub?.status ?? null,
      checkout_required: freeUsed + freeReserved >= freeLimit,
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
      free_reserved: 0,
      free_limit: limit,
      checkout_required: used >= limit,
    }
  }

  const guest = await getGuestSessionFromCookie()
  const guestUsed = guest?.usedJobs ?? 0
  const guestReserved = guest?.reservedJobs ?? 0
  return {
    plan_code: 'guest',
    mode: 'guest',
    free_used: guestUsed,
    free_reserved: guestReserved,
    free_limit: GUEST_MAX,
    checkout_required: guestUsed + guestReserved >= GUEST_MAX,
  }
}

export interface ValidatedUploadPlanInfo {
  planCode: string
  mimeType: string
  pageCount: number
  billablePages: number
  maxPagesPerJob: number
  maxFileBytes: number
  cameraPageMultiplier: number
}

/**
 * Enforce PlanLimit (`maxFileBytes`, magic-byte format, and actual server-inspected `maxPagesPerJob`)
 * BEFORE creating a job, uploading to cloud storage, or reserving quota.
 */
export async function validateUploadAgainstPlanLimits(opts: {
  fileSize: number
  claimedMime: string
  fileBuffer: Buffer
  captureSource: CaptureSource
  organizationId?: string | null
  isGuest?: boolean
}): Promise<ValidatedUploadPlanInfo> {
  if (!Number.isFinite(opts.fileSize) || opts.fileSize <= 0 || opts.fileBuffer.length === 0) {
    throw Object.assign(new Error('Uploaded file is empty'), {
      code: 'UNSUPPORTED_TYPE',
      statusCode: 400,
    })
  }

  const limits = await resolveEffectivePlanLimits(db, {
    organizationId: opts.organizationId,
    isGuest: opts.isGuest,
  })

  if (opts.fileSize > limits.maxFileBytes || opts.fileBuffer.length > limits.maxFileBytes) {
    const mb = Math.round((limits.maxFileBytes / (1024 * 1024)) * 10) / 10
    throw Object.assign(
      new Error(`File exceeds maximum size of ${mb} MB for ${limits.planCode} plan.`),
      {
        code: 'MAX_FILE_SIZE_EXCEEDED',
        statusCode: 413,
        checkout: limits.planCode === 'free' || limits.planCode === 'guest',
      },
    )
  }

  // Inspect actual bytes & page structure on the server (never trusting client page_count)
  const inspected = inspectDocumentPages(opts.fileBuffer, opts.claimedMime)
  const kindToMime: Record<typeof inspected.kind, string> = {
    pdf: 'application/pdf',
    png: 'image/png',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    tiff: 'image/tiff',
  }
  const mimeType = kindToMime[inspected.kind]

  const claimed = opts.claimedMime === 'image/jpg' ? 'image/jpeg' : opts.claimedMime
  if (
    claimed &&
    claimed !== 'application/octet-stream' &&
    claimed !== mimeType &&
    !(claimed.startsWith('image/') && mimeType.startsWith('image/'))
  ) {
    throw Object.assign(
      new Error(`Content-Type ${claimed} does not match file bytes (${mimeType})`),
      { code: 'UNSUPPORTED_TYPE', statusCode: 400 },
    )
  }

  if (inspected.pageCount > limits.maxPagesPerJob) {
    throw Object.assign(
      new Error(
        `Document has ${inspected.pageCount} pages, exceeding the ${limits.maxPagesPerJob}-page per-job limit for the ${limits.planCode} plan.`,
      ),
      {
        code: 'MAX_PAGES_PER_JOB_EXCEEDED',
        statusCode: 422,
        checkout: limits.planCode === 'free' || limits.planCode === 'guest',
      },
    )
  }

  const billablePages = computeBillablePages(
    inspected.pageCount,
    mimeType === 'application/pdf' && opts.captureSource === 'camera'
      ? 'upload'
      : opts.captureSource,
    limits.cameraPageMultiplier,
  )

  return {
    planCode: limits.planCode,
    mimeType,
    pageCount: inspected.pageCount,
    billablePages,
    maxPagesPerJob: limits.maxPagesPerJob,
    maxFileBytes: limits.maxFileBytes,
    cameraPageMultiplier: limits.cameraPageMultiplier,
  }
}

async function lockRowForUpdate(
  tx: TxLike,
  target: 'CreditLot' | 'Organization' | 'GuestSession',
  id: string,
) {
  if (target === 'CreditLot') {
    await tx.$queryRaw`SELECT id FROM "CreditLot" WHERE "organizationId" = ${id} AND status = 'active' FOR UPDATE`
  } else if (target === 'Organization') {
    await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${id} FOR UPDATE`
  } else {
    await tx.$queryRaw`SELECT id FROM "GuestSession" WHERE id = ${id} FOR UPDATE`
  }
}

export interface ReserveQuotaInput {
  jobId: string
  idempotencyKey?: string
  organizationId?: string | null
  userId?: string | null
  guestSessionId?: string | null
  templateId?: string | null
  pageCount: number
  billablePages: number
  fileSize: number
}

/**
 * Atomically reserve quota for a job inside a PostgreSQL row-locked transaction.
 *
 * Guarantees:
 * - Two concurrent requests cannot consume the same available credits.
 * - Credit balances (`CreditLot.remainingPages`, free counters, guest counters) can never become negative.
 * - Duplicate calls for the same `jobId` / `idempotencyKey` return the existing reservation without double-charging.
 * - Writes an immutable `quota_reserved` entry in `UsageLedger`.
 */
export async function reserveQuotaForJob(input: ReserveQuotaInput) {
  const idemKey = (input.idempotencyKey || `job_reserve:${input.jobId}`).trim()
  const requiredPages = Math.max(1, Math.floor(input.billablePages))
  const pageCount = Math.max(1, Math.floor(input.pageCount))
  const now = new Date()

  await ensurePlansSeeded()

  // Expire entitlements in a SEPARATE committed transaction first.
  // If we expired inside the reserve transaction and then threw INSUFFICIENT_QUOTA /
  // SUBSCRIPTION_EXPIRED, the expiration (and its entitlement_expired ledger entry)
  // would roll back — leaving stale active lots and an inconsistent ledger forever.
  if (input.organizationId) {
    await db.$transaction(async (tx) => {
      await expireDueEntitlements(tx, input.organizationId!, now)
    })
  }

  return db.$transaction(async (tx) => {
    // 1) Idempotency guard (by jobId or idempotencyKey)
    const existingByJob = await tx.quotaReservation.findUnique({ where: { jobId: input.jobId } })
    if (existingByJob) {
      return { reservation: existingByJob, alreadyReserved: true }
    }
    const existingByKey = await tx.quotaReservation.findUnique({
      where: { idempotencyKey: idemKey },
    })
    if (existingByKey) {
      return { reservation: existingByKey, alreadyReserved: true }
    }

    // 2) Guest trial path (strictly isolated from organizations)
    const isGuest = Boolean(input.guestSessionId && !input.userId && !input.organizationId)
    if (isGuest) {
      const guestId = input.guestSessionId!
      await lockRowForUpdate(tx, 'GuestSession', guestId)

      const guest = await tx.guestSession.findUnique({ where: { id: guestId } })
      if (!guest) {
        throw Object.assign(new Error('Guest session not found'), {
          code: 'UNAUTHORIZED',
          statusCode: 401,
        })
      }

      const guestPlan = await tx.plan.findUnique({
        where: { code: 'guest' },
        include: { limits: true },
      })
      const guestFallback = getStaticPlanDef('guest')!
      const maxPages = guestPlan?.limits?.maxPagesPerJob ?? guestFallback.maxPagesPerJob
      const maxBytes = guestPlan?.limits?.maxFileBytes ?? guestFallback.maxFileBytes
      const guestLimit = Math.max(GUEST_MAX, guestPlan?.limits?.maxJobsLifetime ?? 0)

      if (input.fileSize > maxBytes) {
        throw Object.assign(new Error('Guest upload exceeds maximum file size (10 MB).'), {
          code: 'MAX_FILE_SIZE_EXCEEDED',
          statusCode: 413,
        })
      }
      if (pageCount > maxPages) {
        throw Object.assign(
          new Error(`Guest trial allows up to ${maxPages} pages per document.`),
          { code: 'MAX_PAGES_PER_JOB_EXCEEDED', statusCode: 422 },
        )
      }
      if (guest.usedJobs + guest.reservedJobs >= guestLimit) {
        throw Object.assign(
          new Error(
            `Guest trial limit (${guestLimit} free extraction${guestLimit === 1 ? '' : 's'}) reached. Sign up for ${FREE_LIFETIME} lifetime free extractions.`,
          ),
          { code: 'INSUFFICIENT_QUOTA', statusCode: 402, checkout: false },
        )
      }

      const updated = await tx.guestSession.updateMany({
        where: {
          id: guestId,
          usedJobs: guest.usedJobs,
          reservedJobs: guest.reservedJobs,
        },
        data: {
          reservedJobs: { increment: 1 },
          lastSeenAt: now,
        },
      })
      if (updated.count !== 1) {
        throw Object.assign(
          new Error('Guest trial limit reached due to concurrent request.'),
          { code: 'INSUFFICIENT_QUOTA', statusCode: 402, checkout: false },
        )
      }

      const reservation = await tx.quotaReservation.create({
        data: {
          jobId: input.jobId,
          idempotencyKey: idemKey,
          guestSessionId: guestId,
          organizationId: null,
          userId: null,
          fundingSource: 'guest_trial',
          planCode: 'guest',
          status: 'reserved',
          reservedPages: requiredPages,
          allocationsJson: '[]',
        },
      })

      await appendLedgerEntry(tx, {
        idempotencyKey: `reserve:${input.jobId}`,
        eventType: 'quota_reserved',
        guestSessionId: guestId,
        organizationId: null,
        jobId: input.jobId,
        pagesDelta: 0,
        billablePages: requiredPages,
        fundingSource: 'guest_trial',
        planCode: 'guest',
      })

      return { reservation, alreadyReserved: false }
    }

    // 3) Organization path (B2C authenticated or B2B API)
    const orgId = input.organizationId
    if (!orgId) {
      throw Object.assign(new Error('Organization required for authenticated extraction'), {
        code: 'UNAUTHORIZED',
        statusCode: 401,
      })
    }

    await lockRowForUpdate(tx, 'Organization', orgId)
    await lockRowForUpdate(tx, 'CreditLot', orgId)
    // Re-run expire idempotently under the row lock (no-op when already expired above).
    await expireDueEntitlements(tx, orgId, now)

    const org = await tx.organization.findUnique({ where: { id: orgId } })
    if (!org) {
      throw Object.assign(new Error('Organization not found'), {
        code: 'UNAUTHORIZED',
        statusCode: 401,
      })
    }

    const user = input.userId
      ? await tx.user.findUnique({ where: { id: input.userId } })
      : null

    const rawActiveLots = await tx.creditLot.findMany({
      where: {
        organizationId: orgId,
        status: 'active',
        remainingPages: { gt: 0 },
        startsAt: { lte: now },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
    })
    const spendableLots = sortSpendableCreditLots(rawActiveLots)
    const totalPaidAvailable = spendableLots.reduce(
      (sum, l) => sum + Math.max(0, l.remainingPages),
      0,
    )

    const latestRecurringSub = await tx.subscription.findFirst({
      where: { organizationId: orgId, purchaseKind: 'subscription' },
      include: { plan: { include: { limits: true } } },
      orderBy: { createdAt: 'desc' },
    })

    // 3a) Spendable paid credits exist and cover requiredPages
    if (totalPaidAvailable >= requiredPages) {
      const effectiveLimits = await resolveEffectivePlanLimits(tx, {
        organizationId: orgId,
        now,
      })
      if (input.fileSize > effectiveLimits.maxFileBytes) {
        throw Object.assign(
          new Error(`File exceeds maximum size for ${effectiveLimits.planCode} plan.`),
          { code: 'MAX_FILE_SIZE_EXCEEDED', statusCode: 413 },
        )
      }
      if (pageCount > effectiveLimits.maxPagesPerJob) {
        throw Object.assign(
          new Error(
            `Document has ${pageCount} pages, exceeding max ${effectiveLimits.maxPagesPerJob} pages/job on ${effectiveLimits.planCode} plan.`,
          ),
          { code: 'MAX_PAGES_PER_JOB_EXCEEDED', statusCode: 422 },
        )
      }

      // Enforce monthly recurring plan ceiling when operating solely on a recurring subscription
      if (effectiveLimits.maxPagesMonth != null && latestRecurringSub?.status === 'active') {
        const subLots = await tx.creditLot.findMany({
          where: { subscriptionId: latestRecurringSub.id },
        })
        const usedOrReservedInCycle = subLots.reduce(
          (acc, l) => acc + l.consumedPages + l.reservedPages,
          0,
        )
        if (usedOrReservedInCycle + requiredPages > effectiveLimits.maxPagesMonth) {
          throw Object.assign(
            new Error(
              `Monthly plan limit (${effectiveLimits.maxPagesMonth} pages/month) reached. Purchase a page pack or upgrade your plan.`,
            ),
            { code: 'PLAN_LIMIT_EXCEEDED', statusCode: 402, checkout: true },
          )
        }
      }

      let remainingToAllocate = requiredPages
      const allocations: CreditAllocation[] = []
      const touchedSubIds = new Set<string>()

      for (const lot of spendableLots) {
        if (remainingToAllocate <= 0) break
        const take = Math.min(lot.remainingPages, remainingToAllocate)
        if (take <= 0) continue

        const upd = await tx.creditLot.updateMany({
          where: {
            id: lot.id,
            status: 'active',
            remainingPages: { gte: take },
          },
          data: {
            remainingPages: { decrement: take },
            reservedPages: { increment: take },
          },
        })
        if (upd.count !== 1) {
          throw Object.assign(
            new Error('Concurrent credit consumption conflict; insufficient available pages.'),
            { code: 'INSUFFICIENT_QUOTA', statusCode: 402, checkout: true },
          )
        }

        allocations.push({
          lotId: lot.id,
          lotType: lot.lotType,
          planCode: lot.planCode,
          subscriptionId: lot.subscriptionId,
          paymentId: lot.paymentId,
          pages: take,
        })
        if (lot.subscriptionId) touchedSubIds.add(lot.subscriptionId)
        remainingToAllocate -= take
      }

      if (remainingToAllocate !== 0) {
        throw Object.assign(new Error('Insufficient page credits for extraction.'), {
          code: 'INSUFFICIENT_QUOTA',
          statusCode: 402,
          checkout: true,
        })
      }

      for (const subId of touchedSubIds) {
        await syncLinkedSubscriptionBalance(tx, subId)
      }

      const primary = allocations[0]
      const allocationsJson = JSON.stringify(allocations)

      const reservation = await tx.quotaReservation.create({
        data: {
          jobId: input.jobId,
          idempotencyKey: idemKey,
          organizationId: orgId,
          userId: input.userId ?? null,
          guestSessionId: null,
          fundingSource: 'paid_credits',
          planCode: effectiveLimits.planCode,
          status: 'reserved',
          reservedPages: requiredPages,
          allocationsJson,
        },
      })

      await appendLedgerEntry(tx, {
        idempotencyKey: `reserve:${input.jobId}`,
        eventType: 'quota_reserved',
        organizationId: orgId,
        userId: input.userId ?? null,
        templateId: input.templateId ?? null,
        jobId: input.jobId,
        pagesDelta: -requiredPages,
        billablePages: requiredPages,
        fundingSource: primary.lotType,
        planCode: primary.planCode,
        creditLotId: primary.lotId,
        subscriptionId: primary.subscriptionId,
        paymentId: primary.paymentId,
        allocationsJson,
      })

      return { reservation, alreadyReserved: false }
    }

    // 3b) Organization has some paid pages (> 0), just not enough to cover requiredPages
    if (totalPaidAvailable > 0 && totalPaidAvailable < requiredPages) {
      throw Object.assign(
        new Error(
          `Insufficient page credits: ${requiredPages} pages required, ${totalPaidAvailable} pages available. Purchase a page pack to continue.`,
        ),
        { code: 'INSUFFICIENT_QUOTA', statusCode: 402, checkout: true },
      )
    }

    // 3c) Zero paid credits available: check past_due / expired recurring subscription states first
    if (latestRecurringSub?.status === 'past_due') {
      throw Object.assign(
        new Error('Subscription payment is past due. Complete payment or buy a page pack to continue.'),
        { code: 'PAYMENT_REQUIRED', statusCode: 402, checkout: true },
      )
    }
    if (latestRecurringSub?.status === 'expired') {
      throw Object.assign(
        new Error('Your subscription period has expired and no prepaid page-pack credits remain.'),
        { code: 'SUBSCRIPTION_EXPIRED', statusCode: 402, checkout: true },
      )
    }

    // 3d) Free Lifetime Allowance (7 lifetime jobs per account/org, strictly within free plan file & page limits)
    const freePlan = await tx.plan.findUnique({
      where: { code: 'free' },
      include: { limits: true },
    })
    const freeFallback = getStaticPlanDef('free')!
    const freeLimit = freePlan?.limits?.maxJobsLifetime ?? FREE_LIFETIME
    const freeMaxPages = freePlan?.limits?.maxPagesPerJob ?? freeFallback.maxPagesPerJob
    const freeMaxBytes = freePlan?.limits?.maxFileBytes ?? freeFallback.maxFileBytes

    const effectiveFreeUsed = Math.max(org.freeJobsUsed, user?.freeJobsUsed ?? 0)
    if (effectiveFreeUsed + org.freeJobsReserved >= freeLimit) {
      throw Object.assign(
        new Error(
          `Free allowance (${freeLimit} lifetime extractions) exhausted and 0 paid page credits remain. Upgrade or purchase a page pack in Settings → Billing.`,
        ),
        { code: 'INSUFFICIENT_QUOTA', statusCode: 402, checkout: true },
      )
    }

    // Check plan limits for Free tier AFTER verifying whether quota is exhausted so exhausted users get 402,
    // while active free users cannot upload 50-page or 40MB files!
    if (input.fileSize > freeMaxBytes) {
      throw Object.assign(
        new Error(`Free plan allows files up to ${Math.round(freeMaxBytes / 1024 / 1024)} MB.`),
        { code: 'MAX_FILE_SIZE_EXCEEDED', statusCode: 413, checkout: true },
      )
    }
    if (pageCount > freeMaxPages) {
      throw Object.assign(
        new Error(`Free plan allows up to ${freeMaxPages} pages per extraction.`),
        { code: 'MAX_PAGES_PER_JOB_EXCEEDED', statusCode: 422, checkout: true },
      )
    }

    const updatedOrg = await tx.organization.updateMany({
      where: {
        id: orgId,
        freeJobsUsed: org.freeJobsUsed,
        freeJobsReserved: org.freeJobsReserved,
      },
      data: {
        freeJobsUsed: effectiveFreeUsed,
        freeJobsReserved: { increment: 1 },
      },
    })
    if (updatedOrg.count !== 1) {
      throw Object.assign(
        new Error('Concurrent free-tier quota limit reached.'),
        { code: 'INSUFFICIENT_QUOTA', statusCode: 402, checkout: true },
      )
    }

    const reservation = await tx.quotaReservation.create({
      data: {
        jobId: input.jobId,
        idempotencyKey: idemKey,
        organizationId: orgId,
        userId: input.userId ?? null,
        guestSessionId: null,
        fundingSource: 'free_lifetime',
        planCode: 'free',
        status: 'reserved',
        reservedPages: requiredPages,
        allocationsJson: '[]',
      },
    })

    await appendLedgerEntry(tx, {
      idempotencyKey: `reserve:${input.jobId}`,
      eventType: 'quota_reserved',
      organizationId: orgId,
      userId: input.userId ?? null,
      templateId: input.templateId ?? null,
      jobId: input.jobId,
      pagesDelta: 0,
      billablePages: requiredPages,
      fundingSource: 'free_lifetime',
      planCode: 'free',
    })

    return { reservation, alreadyReserved: false }
  })
}

/**
 * Reconcile a job's reservation once the worker has parsed the document with PyMuPDF/Pillow
 * and knows the authoritative `actualPageCount` and `actualBillablePages`.
 */
export async function reconcileParsedJobQuota(opts: {
  jobId: string
  actualPageCount: number
  actualBillablePages: number
}) {
  const pageCount = Math.max(1, Math.floor(opts.actualPageCount))
  const billablePages = Math.max(1, Math.floor(opts.actualBillablePages))

  let limitFailureToThrow: (Error & { code?: string; statusCode?: number }) | null = null

  const txResult = await db.$transaction(async (tx) => {
    const res = await tx.quotaReservation.findUnique({ where: { jobId: opts.jobId } })
    if (!res || res.status !== 'reserved') {
      return { reservation: res, adjusted: false }
    }

    const plan = await tx.plan.findUnique({
      where: { code: res.planCode },
      include: { limits: true },
    })
    const fallback = getStaticPlanDef(res.planCode) ?? getStaticPlanDef('free')!
    const maxPages = plan?.limits?.maxPagesPerJob ?? fallback.maxPagesPerJob

    if (pageCount > maxPages) {
      await releaseReservationInTx(tx, res.id, 'MAX_PAGES_PER_JOB_EXCEEDED')
      limitFailureToThrow = Object.assign(
        new Error(
          `Parsed document has ${pageCount} pages, exceeding max ${maxPages} pages/job for ${res.planCode}.`,
        ),
        { code: 'MAX_PAGES_PER_JOB_EXCEEDED', statusCode: 422 },
      )
      return { reservation: res, adjusted: false }
    }

    const delta = billablePages - res.reservedPages
    if (delta === 0) {
      return { reservation: res, adjusted: false }
    }

    if (res.fundingSource !== 'paid_credits') {
      const updated = await tx.quotaReservation.update({
        where: { id: res.id },
        data: { reservedPages: billablePages },
      })
      return { reservation: updated, adjusted: true }
    }

    const orgId = res.organizationId!
    await lockRowForUpdate(tx, 'CreditLot', orgId)
    const allocations = JSON.parse(res.allocationsJson || '[]') as CreditAllocation[]
    const touchedSubIds = new Set<string>()

    if (delta > 0) {
      // Need additional pages from active spendable CreditLots
      const now = new Date()
      const rawLots = await tx.creditLot.findMany({
        where: {
          organizationId: orgId,
          status: 'active',
          remainingPages: { gt: 0 },
          startsAt: { lte: now },
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
      })
      const lots = sortSpendableCreditLots(rawLots)
      const avail = lots.reduce((s, l) => s + l.remainingPages, 0)
      if (avail < delta) {
        await releaseReservationInTx(tx, res.id, 'INSUFFICIENT_QUOTA_AFTER_PARSE')
        limitFailureToThrow = Object.assign(
          new Error(
            `Parsed document requires ${billablePages} billable pages, exceeding available credit balance.`,
          ),
          { code: 'INSUFFICIENT_QUOTA', statusCode: 402 },
        )
        return { reservation: res, adjusted: false }
      }

      let needed = delta
      for (const lot of lots) {
        if (needed <= 0) break
        const take = Math.min(lot.remainingPages, needed)
        if (take <= 0) continue
        const upd = await tx.creditLot.updateMany({
          where: { id: lot.id, status: 'active', remainingPages: { gte: take } },
          data: {
            remainingPages: { decrement: take },
            reservedPages: { increment: take },
          },
        })
        if (upd.count !== 1) {
          throw Object.assign(new Error('Concurrent credit conflict during parse adjustment'), {
            code: 'INSUFFICIENT_QUOTA',
            statusCode: 402,
          })
        }
        const existingAlloc = allocations.find((a) => a.lotId === lot.id)
        if (existingAlloc) {
          existingAlloc.pages += take
        } else {
          allocations.push({
            lotId: lot.id,
            lotType: lot.lotType,
            planCode: lot.planCode,
            subscriptionId: lot.subscriptionId,
            paymentId: lot.paymentId,
            pages: take,
          })
        }
        if (lot.subscriptionId) touchedSubIds.add(lot.subscriptionId)
        needed -= take
      }
    } else {
      // Release excess reserved pages (LIFO from allocations)
      let toReturn = Math.abs(delta)
      for (let i = allocations.length - 1; i >= 0 && toReturn > 0; i--) {
        const alloc = allocations[i]
        const giveBack = Math.min(alloc.pages, toReturn)
        if (giveBack <= 0) continue
        await tx.creditLot.update({
          where: { id: alloc.lotId },
          data: {
            remainingPages: { increment: giveBack },
            reservedPages: { decrement: giveBack },
          },
        })
        alloc.pages -= giveBack
        if (alloc.subscriptionId) touchedSubIds.add(alloc.subscriptionId)
        toReturn -= giveBack
      }
    }

    const cleanedAllocations = allocations.filter((a) => a.pages > 0)
    for (const subId of touchedSubIds) {
      await syncLinkedSubscriptionBalance(tx, subId)
    }

    const updated = await tx.quotaReservation.update({
      where: { id: res.id },
      data: {
        reservedPages: billablePages,
        allocationsJson: JSON.stringify(cleanedAllocations),
      },
    })

    await appendLedgerEntry(tx, {
      idempotencyKey: `adjust:${opts.jobId}:${billablePages}`,
      eventType: 'quota_adjusted',
      organizationId: orgId,
      userId: res.userId,
      jobId: opts.jobId,
      pagesDelta: -delta,
      billablePages,
      fundingSource: 'paid_credits',
      planCode: res.planCode,
      allocationsJson: JSON.stringify(cleanedAllocations),
    })

    return { reservation: updated, adjusted: true }
  })

  if (limitFailureToThrow) {
    // Notice: transaction above SUCCEEDED, committing the released reservation before throwing!
    throw limitFailureToThrow
  }

  return txResult
}

async function releaseReservationInTx(
  tx: TxLike,
  reservationId: string,
  reason: string,
): Promise<{ released: boolean }> {
  const res = await tx.quotaReservation.findUnique({ where: { id: reservationId } })
  if (!res || res.status !== 'reserved') {
    return { released: false }
  }

  const now = new Date()
  const claimed = await tx.quotaReservation.updateMany({
    where: { id: res.id, status: 'reserved' },
    data: {
      status: 'released',
      releasedPages: res.reservedPages,
      releaseReason: reason,
      releasedAt: now,
    },
  })
  if (claimed.count !== 1) {
    return { released: false }
  }

  let paidPagesRestored = 0
  if (res.fundingSource === 'paid_credits' && res.organizationId) {
    await lockRowForUpdate(tx, 'CreditLot', res.organizationId)
    const allocations = JSON.parse(res.allocationsJson || '[]') as CreditAllocation[]
    const touchedSubIds = new Set<string>()
    for (const alloc of allocations) {
      if (alloc.pages <= 0) continue
      const lot = await tx.creditLot.findUnique({ where: { id: alloc.lotId } })
      if (!lot) continue
      const isExpired = Boolean(lot.expiresAt && lot.expiresAt <= now)
      await tx.creditLot.update({
        where: { id: lot.id },
        data: {
          reservedPages: { decrement: alloc.pages },
          ...(isExpired ? {} : { remainingPages: { increment: alloc.pages }, status: 'active' }),
        },
      })
      if (!isExpired) {
        paidPagesRestored += alloc.pages
      }
      if (lot.subscriptionId) touchedSubIds.add(lot.subscriptionId)
    }
    for (const subId of touchedSubIds) {
      await syncLinkedSubscriptionBalance(tx, subId)
    }
  } else if (res.fundingSource === 'free_lifetime' && res.organizationId) {
    await lockRowForUpdate(tx, 'Organization', res.organizationId)
    const org = await tx.organization.findUnique({ where: { id: res.organizationId } })
    if (org && org.freeJobsReserved > 0) {
      await tx.organization.update({
        where: { id: org.id },
        data: { freeJobsReserved: { decrement: 1 } },
      })
    }
  } else if (res.fundingSource === 'guest_trial' && res.guestSessionId) {
    await lockRowForUpdate(tx, 'GuestSession', res.guestSessionId)
    const guest = await tx.guestSession.findUnique({ where: { id: res.guestSessionId } })
    if (guest && guest.reservedJobs > 0) {
      await tx.guestSession.update({
        where: { id: guest.id },
        data: { reservedJobs: { decrement: 1 } },
      })
    }
  }

  const reserveLedger = await tx.usageLedger.findUnique({
    where: { idempotencyKey: `reserve:${res.jobId}` },
  })

  await appendLedgerEntry(tx, {
    idempotencyKey: `release:${res.jobId}`,
    eventType: 'quota_released',
    organizationId: res.organizationId,
    guestSessionId: res.guestSessionId,
    userId: res.userId,
    jobId: res.jobId,
    pagesDelta: paidPagesRestored,
    billablePages: res.reservedPages,
    fundingSource: res.fundingSource,
    planCode: res.planCode,
    allocationsJson: res.allocationsJson,
    compensatesLedgerId: reserveLedger?.id ?? null,
  })

  return { released: true }
}

/**
 * Release a job's quota reservation on terminal failure, upload error, cancellation, or stuck-job sweep.
 * Safe and idempotent on duplicate failure events.
 */
export async function releaseQuotaReservation(opts: {
  jobId: string
  reason: string
}) {
  return db.$transaction(async (tx) => {
    const res = await tx.quotaReservation.findUnique({ where: { jobId: opts.jobId } })
    if (!res) {
      return { reservation: null, alreadyReleased: true }
    }
    if (res.status !== 'reserved') {
      return { reservation: res, alreadyReleased: true }
    }
    await releaseReservationInTx(tx, res.id, opts.reason)
    const updated = await tx.quotaReservation.findUnique({ where: { id: res.id } })
    return { reservation: updated, alreadyReleased: false }
  })
}

export interface CommitQuotaInput {
  jobId: string
  billablePages?: number | null
  modelUsed?: string | null
  usedFallback?: boolean
  templateId?: string | null
  tierMixJson?: string | null
}

/**
 * Commit a job's quota reservation as permanently consumed upon successful extraction completion.
 *
 * Also handles legacy jobs created before Phase 3 that had no prior `QuotaReservation` row,
 * while strictly preventing duplicate charges on repeated `extraction.completed` events.
 */
export async function commitQuotaReservation(input: CommitQuotaInput) {
  return db.$transaction(async (tx) => {
    const existingConsumeLedger = await tx.usageLedger.findUnique({
      where: { idempotencyKey: `consume:${input.jobId}` },
    })
    const res = await tx.quotaReservation.findUnique({ where: { jobId: input.jobId } })

    if (res && res.status === 'committed') {
      return {
        reservation: res,
        ledgerEntry: existingConsumeLedger,
        alreadyCommitted: true,
      }
    }
    if (existingConsumeLedger && !res) {
      return {
        reservation: null,
        ledgerEntry: existingConsumeLedger,
        alreadyCommitted: true,
      }
    }

    const job = await tx.job.findUnique({ where: { id: input.jobId } })
    if (!job) {
      throw Object.assign(new Error('Job not found for quota commit'), {
        code: 'JOB_NOT_FOUND',
        statusCode: 404,
      })
    }

    // Legacy fallback if job was created directly in DB without reserveQuotaForJob (e.g. older tests/rows)
    if (!res) {
      const isGuestLegacy = Boolean(job.guestSessionId && !job.userId) || !job.organizationId
      const pages = Math.max(1, input.billablePages ?? job.billablePages ?? job.pageCount ?? 1)
      const unitCostPaise = estimateUnitCostPaise(input.modelUsed ?? job.llmModelUsed)
      const costInrPaise = estimateCostPaise(input.modelUsed ?? job.llmModelUsed, pages)

      if (isGuestLegacy) {
        if (job.guestSessionId) {
          const validGuest = await tx.guestSession.findUnique({
            where: { id: job.guestSessionId },
          })
          if (validGuest) {
            const { entry } = await appendLedgerEntry(tx, {
              idempotencyKey: `consume:${job.id}`,
              eventType: 'quota_consumed',
              guestSessionId: validGuest.id,
              organizationId: null,
              jobId: job.id,
              pagesDelta: 0,
              billablePages: pages,
              unitCostPaise,
              costInrPaise,
              fundingSource: 'guest_trial',
              planCode: 'guest',
              modelUsed: input.modelUsed ?? job.llmModelUsed,
              tierMixJson: input.tierMixJson ?? null,
            })
            return { reservation: null, ledgerEntry: entry, alreadyCommitted: false }
          }
        }
        return { reservation: null, ledgerEntry: null, alreadyCommitted: true }
      }

      // Deduct atomically from active CreditLots if present for legacy unreserved org job
      const orgId = job.organizationId!
      await lockRowForUpdate(tx, 'CreditLot', orgId)
      await expireDueEntitlements(tx, orgId, new Date())
      const rawLots = await tx.creditLot.findMany({
        where: {
          organizationId: orgId,
          status: 'active',
          remainingPages: { gt: 0 },
        },
      })
      const lots = sortSpendableCreditLots(rawLots)
      let needed = pages
      let deducted = 0
      const allocations: CreditAllocation[] = []
      const touchedSubs = new Set<string>()
      for (const lot of lots) {
        if (needed <= 0) break
        const take = Math.min(lot.remainingPages, needed)
        if (take <= 0) continue
        const u = await tx.creditLot.updateMany({
          where: { id: lot.id, status: 'active', remainingPages: { gte: take } },
          data: {
            remainingPages: { decrement: take },
            consumedPages: { increment: take },
          },
        })
        if (u.count === 1) {
          deducted += take
          needed -= take
          allocations.push({
            lotId: lot.id,
            lotType: lot.lotType,
            planCode: lot.planCode,
            subscriptionId: lot.subscriptionId,
            paymentId: lot.paymentId,
            pages: take,
          })
          if (lot.subscriptionId) touchedSubs.add(lot.subscriptionId)
        }
      }
      for (const subId of touchedSubs) {
        await syncLinkedSubscriptionBalance(tx, subId)
      }

      const { entry } = await appendLedgerEntry(tx, {
        idempotencyKey: `consume:${job.id}`,
        eventType: 'quota_consumed',
        organizationId: orgId,
        userId: job.userId,
        templateId: input.templateId ?? job.templateId,
        jobId: job.id,
        pagesDelta: -deducted,
        billablePages: pages,
        unitCostPaise,
        costInrPaise,
        fundingSource: deducted > 0 ? allocations[0].lotType : 'free_lifetime',
        planCode: deducted > 0 ? allocations[0].planCode : 'free',
        creditLotId: allocations[0]?.lotId ?? null,
        subscriptionId: allocations[0]?.subscriptionId ?? null,
        paymentId: allocations[0]?.paymentId ?? null,
        allocationsJson: allocations.length ? JSON.stringify(allocations) : null,
        modelUsed: input.modelUsed ?? job.llmModelUsed,
        tierMixJson: input.tierMixJson ?? null,
      })
      return { reservation: null, ledgerEntry: entry, alreadyCommitted: false }
    }

    if (res.status !== 'reserved') {
      throw Object.assign(
        new Error(`Cannot commit quota reservation in status "${res.status}"`),
        { code: 'INVALID_STATE', statusCode: 409 },
      )
    }

    const now = new Date()
    const finalPages = Math.max(1, res.reservedPages)
    const claimed = await tx.quotaReservation.updateMany({
      where: { id: res.id, status: 'reserved' },
      data: {
        status: 'committed',
        committedPages: finalPages,
        committedAt: now,
      },
    })
    if (claimed.count !== 1) {
      const latest = await tx.quotaReservation.findUnique({ where: { id: res.id } })
      return {
        reservation: latest,
        ledgerEntry: existingConsumeLedger,
        alreadyCommitted: true,
      }
    }

    const allocations = JSON.parse(res.allocationsJson || '[]') as CreditAllocation[]
    let primaryFunding: string = res.fundingSource
    let primaryLotId: string | null = null
    let primarySubId: string | null = null
    let primaryPaymentId: string | null = null

    if (res.fundingSource === 'paid_credits' && res.organizationId) {
      await lockRowForUpdate(tx, 'CreditLot', res.organizationId)
      for (const alloc of allocations) {
        if (alloc.pages <= 0) continue
        const lot = await tx.creditLot.findUnique({ where: { id: alloc.lotId } })
        if (!lot) continue
        const nextReserved = Math.max(0, lot.reservedPages - alloc.pages)
        const nextConsumed = lot.consumedPages + alloc.pages
        const nextStatus =
          lot.remainingPages === 0 && nextReserved === 0 && lot.status === 'active'
            ? 'exhausted'
            : lot.status
        await tx.creditLot.update({
          where: { id: lot.id },
          data: {
            reservedPages: nextReserved,
            consumedPages: nextConsumed,
            status: nextStatus,
          },
        })
      }
      if (allocations[0]) {
        primaryFunding = allocations[0].lotType
        primaryLotId = allocations[0].lotId
        primarySubId = allocations[0].subscriptionId
        primaryPaymentId = allocations[0].paymentId
      }
    } else if (res.fundingSource === 'free_lifetime' && res.organizationId) {
      await lockRowForUpdate(tx, 'Organization', res.organizationId)
      const org = await tx.organization.findUnique({ where: { id: res.organizationId } })
      if (org) {
        await tx.organization.update({
          where: { id: org.id },
          data: {
            freeJobsReserved: Math.max(0, org.freeJobsReserved - 1),
            freeJobsUsed: { increment: 1 },
          },
        })
      }
      if (res.userId) {
        await tx.user.updateMany({
          where: { id: res.userId },
          data: { freeJobsUsed: { increment: 1 } },
        })
      }
    } else if (res.fundingSource === 'guest_trial' && res.guestSessionId) {
      await lockRowForUpdate(tx, 'GuestSession', res.guestSessionId)
      const guest = await tx.guestSession.findUnique({ where: { id: res.guestSessionId } })
      if (guest) {
        await tx.guestSession.update({
          where: { id: guest.id },
          data: {
            reservedJobs: Math.max(0, guest.reservedJobs - 1),
            usedJobs: { increment: 1 },
            lastSeenAt: now,
          },
        })
      }
    }

    const modelUsed = input.modelUsed ?? job.llmModelUsed
    const unitCostPaise = estimateUnitCostPaise(modelUsed)
    const costInrPaise = estimateCostPaise(modelUsed, finalPages)
    const tierMixJson =
      input.tierMixJson ??
      JSON.stringify({
        model_used: modelUsed,
        used_fallback: Boolean(input.usedFallback ?? job.usedFallback),
        billable_pages: finalPages,
        unit_cost_paise: unitCostPaise,
        cost_inr_paise: costInrPaise,
      })

    const { entry } = await appendLedgerEntry(tx, {
      idempotencyKey: `consume:${res.jobId}`,
      eventType: 'quota_consumed',
      organizationId: res.organizationId,
      guestSessionId: res.guestSessionId,
      userId: res.userId ?? job.userId,
      templateId: input.templateId ?? job.templateId,
      jobId: res.jobId,
      // Balance impact was already recorded on `quota_reserved` (-reservedPages); commit records 0 additional delta
      pagesDelta: 0,
      billablePages: finalPages,
      unitCostPaise,
      costInrPaise,
      fundingSource: primaryFunding,
      planCode: res.planCode,
      creditLotId: primaryLotId,
      subscriptionId: primarySubId,
      paymentId: primaryPaymentId,
      allocationsJson: res.allocationsJson,
      modelUsed,
      tierMixJson,
    })

    const updatedRes = await tx.quotaReservation.findUnique({ where: { id: res.id } })
    return {
      reservation: updatedRes,
      ledgerEntry: entry,
      alreadyCommitted: false,
    }
  })
}

/**
 * Refund a previously committed job via compensating CreditLot restoration + immutable UsageLedger entry.
 * Never deletes or mutates prior `quota_consumed` ledger rows.
 */
export async function refundCommittedJob(opts: {
  jobId: string
  refundKey?: string
  reason: string
  actorId?: string | null
}) {
  const refundIdem = `refund:${opts.jobId}:${opts.refundKey || 'full'}`

  return db.$transaction(async (tx) => {
    const res = await tx.quotaReservation.findUnique({ where: { jobId: opts.jobId } })
    if (!res) {
      throw Object.assign(new Error('Quota reservation not found for job'), {
        code: 'NOT_FOUND',
        statusCode: 404,
      })
    }
    if (res.status === 'refunded') {
      return { reservation: res, alreadyRefunded: true }
    }
    if (res.status !== 'committed') {
      throw Object.assign(
        new Error(`Only committed reservations can be refunded (current: ${res.status})`),
        { code: 'INVALID_STATE', statusCode: 409 },
      )
    }

    const now = new Date()
    const claimed = await tx.quotaReservation.updateMany({
      where: { id: res.id, status: 'committed' },
      data: {
        status: 'refunded',
        refundedPages: res.committedPages,
        releaseReason: opts.reason,
        refundedAt: now,
      },
    })
    if (claimed.count !== 1) {
      const latest = await tx.quotaReservation.findUnique({ where: { id: res.id } })
      return { reservation: latest, alreadyRefunded: true }
    }

    let paidPagesRestored = 0
    if (res.fundingSource === 'paid_credits' && res.organizationId) {
      await lockRowForUpdate(tx, 'CreditLot', res.organizationId)
      const allocations = JSON.parse(res.allocationsJson || '[]') as CreditAllocation[]
      const touchedSubIds = new Set<string>()
      for (const alloc of allocations) {
        if (alloc.pages <= 0) continue
        const lot = await tx.creditLot.findUnique({ where: { id: alloc.lotId } })
        if (lot && (!lot.expiresAt || lot.expiresAt > now)) {
          await tx.creditLot.update({
            where: { id: lot.id },
            data: {
              remainingPages: { increment: alloc.pages },
              consumedPages: Math.max(0, lot.consumedPages - alloc.pages),
              status: 'active',
            },
          })
          paidPagesRestored += alloc.pages
          if (lot.subscriptionId) touchedSubIds.add(lot.subscriptionId)
        } else {
          // Originating lot expired: issue a non-expiring compensating adjustment CreditLot so customer isn't shortchanged
          await tx.creditLot.create({
            data: {
              organizationId: res.organizationId,
              lotType: 'reconciliation_adjustment',
              sourceType: 'reconciliation',
              sourceId: `${refundIdem}:${alloc.lotId}`,
              planCode: alloc.planCode,
              grantedPages: alloc.pages,
              remainingPages: alloc.pages,
              reservedPages: 0,
              consumedPages: 0,
              status: 'active',
              expiresAt: null,
              metadataJson: JSON.stringify({ refundForJobId: opts.jobId, reason: opts.reason }),
            },
          })
          paidPagesRestored += alloc.pages
        }
      }
      for (const subId of touchedSubIds) {
        await syncLinkedSubscriptionBalance(tx, subId)
      }
    } else if (res.fundingSource === 'free_lifetime' && res.organizationId) {
      await lockRowForUpdate(tx, 'Organization', res.organizationId)
      const org = await tx.organization.findUnique({ where: { id: res.organizationId } })
      if (org && org.freeJobsUsed > 0) {
        await tx.organization.update({
          where: { id: org.id },
          data: { freeJobsUsed: { decrement: 1 } },
        })
      }
      if (res.userId) {
        const u = await tx.user.findUnique({ where: { id: res.userId } })
        if (u && u.freeJobsUsed > 0) {
          await tx.user.update({
            where: { id: u.id },
            data: { freeJobsUsed: { decrement: 1 } },
          })
        }
      }
    } else if (res.fundingSource === 'guest_trial' && res.guestSessionId) {
      await lockRowForUpdate(tx, 'GuestSession', res.guestSessionId)
      const g = await tx.guestSession.findUnique({ where: { id: res.guestSessionId } })
      if (g && g.usedJobs > 0) {
        await tx.guestSession.update({
          where: { id: g.id },
          data: { usedJobs: { decrement: 1 } },
        })
      }
    }

    const consumeEntry = await tx.usageLedger.findUnique({
      where: { idempotencyKey: `consume:${opts.jobId}` },
    })
    const reversedCostPaise = consumeEntry ? -Math.abs(consumeEntry.costInrPaise) : 0

    const { entry } = await appendLedgerEntry(tx, {
      idempotencyKey: refundIdem,
      eventType: 'quota_refunded',
      organizationId: res.organizationId,
      guestSessionId: res.guestSessionId,
      userId: res.userId,
      jobId: opts.jobId,
      pagesDelta: paidPagesRestored,
      billablePages: -Math.abs(res.committedPages),
      unitCostPaise: consumeEntry?.unitCostPaise ?? 0,
      costInrPaise: reversedCostPaise,
      fundingSource: res.fundingSource,
      planCode: res.planCode,
      allocationsJson: res.allocationsJson,
      compensatesLedgerId: consumeEntry?.id ?? null,
    })

    if (res.organizationId) {
      await tx.auditLog.create({
        data: {
          organizationId: res.organizationId,
          actorId: opts.actorId ?? null,
          actorType: opts.actorId ? 'user' : 'system',
          action: 'quota.job_refunded',
          resourceType: 'job',
          resourceId: opts.jobId,
          metadataJson: JSON.stringify({
            reason: opts.reason,
            pagesRestored: paidPagesRestored,
            ledgerEntryId: entry.id,
          }),
        },
      })
    }

    const updatedRes = await tx.quotaReservation.findUnique({ where: { id: res.id } })
    return { reservation: updatedRes, ledgerEntry: entry, alreadyRefunded: false }
  })
}

/**
 * Auditable Guest-to-Registered conversion on signup:
 * Links verified GuestSession to the newly created User/Organization without duplicating usage
 * or consuming any of the user's 7 signed-up free extractions.
 */
export async function linkGuestSessionOnSignup(
  tx: TxLike,
  opts: {
    rawGuestCookie: string | null
    userId: string
    organizationId: string
  },
): Promise<{ converted: boolean; migratedJobs: number }> {
  if (!opts.rawGuestCookie || !UUID_RE.test(opts.rawGuestCookie)) {
    return { converted: false, migratedJobs: 0 }
  }
  const fingerprint = hashGuestToken(opts.rawGuestCookie)
  const guest = await tx.guestSession.findUnique({ where: { deviceFingerprint: fingerprint } })
  if (!guest || guest.convertedToUserId) {
    return { converted: false, migratedJobs: 0 }
  }

  const now = new Date()
  const updated = await tx.guestSession.updateMany({
    where: { id: guest.id, convertedToUserId: null },
    data: {
      convertedToUserId: opts.userId,
      convertedAt: now,
    },
  })
  if (updated.count !== 1) {
    return { converted: false, migratedJobs: 0 }
  }

  // Re-scope only isolated completed guest jobs (`organizationId: null, userId: null`) to the new account's shelf
  const migrated = await tx.job.updateMany({
    where: {
      guestSessionId: guest.id,
      organizationId: null,
      userId: null,
      status: 'completed',
    },
    data: {
      organizationId: opts.organizationId,
      userId: opts.userId,
      guestSessionId: null,
    },
  })

  await tx.auditLog.create({
    data: {
      organizationId: opts.organizationId,
      actorId: opts.userId,
      actorType: 'user',
      action: 'guest.converted_on_signup',
      resourceType: 'guest_session',
      resourceId: guest.id,
      metadataJson: JSON.stringify({
        guestUsedJobs: guest.usedJobs,
        migratedCompletedJobs: migrated.count,
      }),
    },
  })

  return { converted: true, migratedJobs: migrated.count }
}

/**
 * Backward-compatible pre-assertions for callers checking quota availability prior to reading file bytes.
 */
export async function assertAuthQuota(userId: string, organizationId?: string | null) {
  const user = await db.user.findUnique({ where: { id: userId } })
  if (!user) {
    throw Object.assign(new Error('User not found'), { code: 'UNAUTHORIZED', statusCode: 401 })
  }
  const snap = await getOrgQuotaSnapshot(organizationId, userId)
  if (snap.subscription_status === 'past_due' && (snap.pages_remaining ?? 0) === 0) {
    throw Object.assign(
      new Error('Subscription payment is past due. Complete payment to continue.'),
      { code: 'PAYMENT_REQUIRED', checkout: true, statusCode: 402 },
    )
  }
  if (snap.subscription_status === 'expired' && (snap.pages_remaining ?? 0) === 0) {
    throw Object.assign(
      new Error('Your subscription period has expired. Renew or purchase a page pack to continue.'),
      { code: 'SUBSCRIPTION_EXPIRED', checkout: true, statusCode: 402 },
    )
  }
  if (snap.checkout_required) {
    throw Object.assign(
      new Error(
        `Free allowance (${snap.free_limit ?? FREE_LIFETIME} extractions) exhausted. Upgrade in Settings → Billing to continue.`,
      ),
      { code: 'INSUFFICIENT_QUOTA', checkout: true, statusCode: 402 },
    )
  }
  return { user, snapshot: snap }
}

export async function assertApiQuota(organizationId: string) {
  const snap = await getOrgQuotaSnapshot(organizationId, null)
  if (snap.subscription_status === 'past_due' && (snap.pages_remaining ?? 0) === 0) {
    throw Object.assign(
      new Error('Subscription payment is past due. Complete payment to continue.'),
      { code: 'PAYMENT_REQUIRED', checkout: true, statusCode: 402 },
    )
  }
  if (snap.subscription_status === 'expired' && (snap.pages_remaining ?? 0) === 0) {
    throw Object.assign(
      new Error('Organization subscription has expired and 0 prepaid pages remain.'),
      { code: 'SUBSCRIPTION_EXPIRED', checkout: true, statusCode: 402 },
    )
  }
  if (snap.checkout_required) {
    throw Object.assign(
      new Error('Organization quota exhausted. Purchase a page pack or plan in Settings → Billing.'),
      { code: 'INSUFFICIENT_QUOTA', checkout: true, statusCode: 402 },
    )
  }
  return { snapshot: snap }
}

export async function assertGuestQuota() {
  const guest = await getOrCreateGuestSession()
  const guestPlan = await getPlanByCode('guest')
  // Env GUEST_MAX_JOBS wins so local/dev can raise the trial without re-seeding PlanLimit.
  const limit = Math.max(GUEST_MAX, guestPlan?.limits?.maxJobsLifetime ?? 0)
  if (guest.usedJobs + guest.reservedJobs >= limit) {
    throw Object.assign(
      new Error(
        `Guest limit is ${limit} free extraction${limit === 1 ? '' : 's'}. Sign up for ${FREE_LIFETIME} lifetime free jobs.`,
      ),
      { code: 'INSUFFICIENT_QUOTA', statusCode: 402, checkout: false },
    )
  }
  return guest
}
