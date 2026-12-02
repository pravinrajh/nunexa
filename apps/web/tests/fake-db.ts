import { randomUUID } from 'crypto'

type RecordMap = Map<string, Record<string, unknown>>

function clone<T>(val: T): T {
  return structuredClone(val)
}

function compareComparable(av: unknown, bv: unknown): number | null {
  if (av instanceof Date && bv instanceof Date) {
    return av.getTime() - bv.getTime()
  }
  if (typeof av === 'number' && typeof bv === 'number') {
    return av - bv
  }
  if (typeof av === 'string' && typeof bv === 'string') {
    return av === bv ? 0 : av < bv ? -1 : 1
  }
  return null
}

function matchesWhere(row: Record<string, unknown>, where: Record<string, unknown> | undefined): boolean {
  if (!where) return true
  for (const [key, cond] of Object.entries(where)) {
    if (cond === undefined) continue
    if (key === 'OR' && Array.isArray(cond)) {
      if (!cond.some((sub) => matchesWhere(row, sub as Record<string, unknown>))) return false
      continue
    }
    if (key === 'AND' && Array.isArray(cond)) {
      if (!cond.every((sub) => matchesWhere(row, sub as Record<string, unknown>))) return false
      continue
    }
    // Prisma `NOT: { ... }` / `NOT: [{...}, ...]` — row matches when the nested condition does NOT match
    if (key === 'NOT') {
      if (Array.isArray(cond)) {
        if (cond.some((sub) => matchesWhere(row, sub as Record<string, unknown>))) return false
      } else if (cond && typeof cond === 'object') {
        if (matchesWhere(row, cond as Record<string, unknown>)) return false
      }
      continue
    }
    // Composite unique shorthand e.g. sourceType_sourceId: { sourceType, sourceId }
    if (
      key.includes('_') &&
      !(key in row) &&
      cond &&
      typeof cond === 'object' &&
      !(cond instanceof Date) &&
      !Array.isArray(cond)
    ) {
      if (!matchesWhere(row, cond as Record<string, unknown>)) return false
      continue
    }

    const val = row[key]
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      const obj = cond as Record<string, unknown>
      if ('equals' in obj) {
        if (obj.equals === null ? (val ?? null) !== null : val !== obj.equals) return false
      }
      if ('not' in obj) {
        if (obj.not === null ? (val ?? null) === null : val === obj.not) return false
      }
      if ('gt' in obj) {
        const cmp = compareComparable(val, obj.gt)
        if (cmp === null || !(cmp > 0)) return false
      }
      if ('gte' in obj) {
        const cmp = compareComparable(val, obj.gte)
        if (cmp === null || !(cmp >= 0)) return false
      }
      if ('lt' in obj) {
        const cmp = compareComparable(val, obj.lt)
        if (cmp === null || !(cmp < 0)) return false
      }
      if ('lte' in obj) {
        const cmp = compareComparable(val, obj.lte)
        if (cmp === null || !(cmp <= 0)) return false
      }
      if ('in' in obj && Array.isArray(obj.in) && !obj.in.includes(val)) return false
      if ('notIn' in obj && Array.isArray(obj.notIn) && obj.notIn.includes(val)) return false
    } else if (cond === null) {
      if ((val ?? null) !== null) return false
    } else {
      if (val !== cond) return false
    }
  }
  return true
}

function selectFields(row: Record<string, unknown>, select?: Record<string, boolean>): Record<string, unknown> {
  if (!select) return clone(row)
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(select)) {
    if (v) out[k] = clone(row[k])
  }
  return out
}

function sortRows(rows: Record<string, unknown>[], orderBy?: unknown): Record<string, unknown>[] {
  if (!orderBy) return rows
  const orders = Array.isArray(orderBy) ? orderBy : [orderBy]
  return [...rows].sort((a, b) => {
    for (const o of orders) {
      for (const [k, dirSpec] of Object.entries(o as Record<string, unknown>)) {
        const dir: 'asc' | 'desc' =
          typeof dirSpec === 'string'
            ? (dirSpec as 'asc' | 'desc')
            : ((dirSpec as { sort?: 'asc' | 'desc' })?.sort ?? 'asc')
        const nulls: 'first' | 'last' | undefined =
          typeof dirSpec === 'object' && dirSpec !== null
            ? (dirSpec as { nulls?: 'first' | 'last' }).nulls
            : undefined

        const av = a[k] as string | number | Date | null | undefined
        const bv = b[k] as string | number | Date | null | undefined
        if (av === bv) continue
        if (av == null && bv == null) continue
        if (av == null) {
          if (nulls === 'last') return 1
          if (nulls === 'first') return -1
          return dir === 'asc' ? -1 : 1
        }
        if (bv == null) {
          if (nulls === 'last') return -1
          if (nulls === 'first') return 1
          return dir === 'asc' ? 1 : -1
        }
        const cmp = av < bv ? -1 : av > bv ? 1 : 0
        if (cmp !== 0) return dir === 'asc' ? cmp : -cmp
      }
    }
    return 0
  })
}

const DEFAULT_FIELDS: Record<string, Record<string, unknown>> = {
  organization: { status: 'active', retentionDays: 90, freeJobsUsed: 0, freeJobsReserved: 0 },
  user: { status: 'active', freeJobsUsed: 0 },
  guestSession: { usedJobs: 0, reservedJobs: 0, convertedToUserId: null, convertedAt: null },
  job: {
    channel: 'b2c',
    captureSource: 'upload',
    mode: 'selected_fields',
    status: 'queued',
    attemptCount: 0,
    maxAttempts: 2,
    usedFallback: false,
    contentSha256: null,
    validationJson: null,
  },
  webhook: { status: 'active', consecutiveFailures: 0, events: 'extraction.completed' },
  webhookDelivery: {
    status: 'pending',
    attemptCount: 0,
    maxAttempts: 5,
  },
  workflowDefinition: { version: 1, isBuiltin: false, isActive: true, stepsJson: '[]', documentType: 'invoice' },
  workflowRun: { status: 'pending' },
  workflowStepRun: { status: 'pending', stepOrder: 0, attemptCount: 0 },
  organizationInvite: { status: 'pending', role: 'member' },
  platformEvent: { eventVersion: 1 },
  plan: { planType: 'subscription', billingPeriodDays: null },
  planLimit: {
    maxPagesPerJob: 10,
    maxFileBytes: 10485760,
    maxJobsLifetime: null,
    maxPagesMonth: null,
    cameraPageMultiplier: 1.5,
    priceInrPaise: 0,
    pagesGranted: 0,
    creditValidityDays: null,
  },
  subscription: {
    purchaseKind: 'subscription',
    status: 'active',
    expectedAmountPaise: 0,
    expectedCurrency: 'INR',
    grantedPages: 0,
    pagesRemainingMonth: 0,
    razorpayOrderId: null,
    razorpayPaymentId: null,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    canceledAt: null,
    cancelReason: null,
  },
  creditLot: {
    amountPaidPaise: 0,
    currency: 'INR',
    reservedPages: 0,
    consumedPages: 0,
    status: 'active',
    expiresAt: null,
    subscriptionId: null,
    orderId: null,
    paymentId: null,
  },
  quotaReservation: {
    status: 'reserved',
    committedPages: 0,
    releasedPages: 0,
    refundedPages: 0,
    allocationsJson: '[]',
    organizationId: null,
    userId: null,
    guestSessionId: null,
  },
  paymentEvent: {
    provider: 'razorpay',
    status: 'processing',
    attempts: 1,
    organizationId: null,
    subscriptionId: null,
    razorpayOrderId: null,
    razorpayPaymentId: null,
  },
  usageLedger: {
    organizationId: null,
    guestSessionId: null,
    userId: null,
    templateId: null,
    jobId: null,
    eventType: 'quota_consumed',
    idempotencyKey: null,
    pagesDelta: 0,
    billablePages: 1,
    unitCostPaise: 0,
    costInrPaise: 0,
    amountPaidPaise: 0,
    currency: 'INR',
    fundingSource: null,
    planCode: null,
    creditLotId: null,
    subscriptionId: null,
    paymentId: null,
    allocationsJson: null,
    compensatesLedgerId: null,
    costInrEstimate: null,
  },
}

const NON_NEGATIVE_FIELDS: Record<string, string[]> = {
  organization: ['freeJobsUsed', 'freeJobsReserved'],
  user: ['freeJobsUsed'],
  guestSession: ['usedJobs', 'reservedJobs'],
  subscription: ['pagesRemainingMonth', 'expectedAmountPaise', 'grantedPages'],
  creditLot: ['grantedPages', 'remainingPages', 'reservedPages', 'consumedPages', 'amountPaidPaise'],
  quotaReservation: ['reservedPages', 'committedPages', 'releasedPages', 'refundedPages'],
}

const UNIQUE_CONSTRAINTS: Record<string, string[][]> = {
  user: [['email']],
  organizationMember: [['organizationId', 'userId']],
  guestSession: [['deviceFingerprint']],
  plan: [['code']],
  planLimit: [['planId']],
  subscription: [['razorpayOrderId'], ['razorpayPaymentId']],
  creditLot: [['sourceType', 'sourceId']],
  quotaReservation: [['jobId'], ['idempotencyKey']],
  paymentEvent: [['providerEventId']],
  usageLedger: [['idempotencyKey']],
  platformEvent: [['idempotencyKey']],
  workflowRun: [['idempotencyKey']],
  workflowStepRun: [['workflowRunId', 'stepKey']],
  workflowDefinition: [['organizationId', 'code', 'version']],
  organizationInvite: [['tokenHash']],
}

function makeUniqueError(table: string, cols: string[]): Error {
  return Object.assign(new Error(`Unique constraint failed on ${table}(${cols.join(',')})`), {
    code: 'P2002',
    meta: { target: cols },
  })
}

function makeCheckError(table: string, col: string, value: unknown): Error {
  return Object.assign(
    new Error(`Check constraint failed on ${table}.${col}: negative value ${String(value)}`),
    { code: 'P2004' },
  )
}

function applyFieldMutation(target: Record<string, unknown>, data: Record<string, unknown>) {
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue
    if (v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v)) {
      const op = v as Record<string, unknown>
      if ('increment' in op) {
        target[k] = Number(target[k] ?? 0) + Number(op.increment)
        continue
      }
      if ('decrement' in op) {
        target[k] = Number(target[k] ?? 0) - Number(op.decrement)
        continue
      }
    }
    target[k] = clone(v)
  }
}

export class FakeDb {
  tables: Record<string, RecordMap> = {
    organization: new Map(),
    user: new Map(),
    organizationMember: new Map(),
    organizationInvite: new Map(),
    guestSession: new Map(),
    template: new Map(),
    job: new Map(),
    apiKey: new Map(),
    webhook: new Map(),
    platformEvent: new Map(),
    webhookDelivery: new Map(),
    workflowDefinition: new Map(),
    workflowRun: new Map(),
    workflowStepRun: new Map(),
    auditLog: new Map(),
    usageLedger: new Map(),
    plan: new Map(),
    planLimit: new Map(),
    subscription: new Map(),
    creditLot: new Map(),
    quotaReservation: new Map(),
    paymentEvent: new Map(),
    documentMemory: new Map(),
  }

  private txChain: Promise<void> = Promise.resolve()
  private inTx = false

  reset() {
    for (const m of Object.values(this.tables)) m.clear()
  }

  private assertInvariants(tableName: string, row: Record<string, unknown>, excludeId?: string) {
    const nonNeg = NON_NEGATIVE_FIELDS[tableName]
    if (nonNeg) {
      for (const col of nonNeg) {
        const val = row[col]
        if (typeof val === 'number' && val < 0) {
          throw makeCheckError(tableName, col, val)
        }
      }
    }

    const uniques = UNIQUE_CONSTRAINTS[tableName]
    if (uniques) {
      const existingRows = Array.from(this.tables[tableName].values())
      for (const cols of uniques) {
        // Nullable unique columns allow multiple NULLs in PostgreSQL
        if (cols.some((c) => row[c] === null || row[c] === undefined)) continue
        const conflict = existingRows.find(
          (other) =>
            other.id !== excludeId && cols.every((c) => other[c] === row[c]),
        )
        if (conflict) {
          throw makeUniqueError(tableName, cols)
        }
      }
    }
  }

  private enrichSubscription(row: Record<string, unknown>, include?: Record<string, unknown>) {
    const copy = clone(row)
    if (include?.plan) {
      const plan = this.tables.plan.get(String(row.planId))
      if (plan) {
        const planCopy = clone(plan)
        const planInc = include.plan as Record<string, unknown>
        if (
          planInc &&
          typeof planInc === 'object' &&
          (planInc as { include?: { limits?: boolean } }).include?.limits
        ) {
          const lim = Array.from(this.tables.planLimit.values()).find((l) => l.planId === plan.id)
          planCopy.limits = lim ? clone(lim) : null
        }
        copy.plan = planCopy
      } else {
        copy.plan = null
      }
    }
    if (include?.creditLots) {
      copy.creditLots = Array.from(this.tables.creditLot.values())
        .filter((l) => l.subscriptionId === row.id)
        .map((l) => clone(l))
    }
    return copy
  }

  private enrichPlan(row: Record<string, unknown>, include?: Record<string, unknown>) {
    const copy = clone(row)
    if (include?.limits) {
      const lim = Array.from(this.tables.planLimit.values()).find((l) => l.planId === row.id)
      copy.limits = lim ? clone(lim) : null
    }
    return copy
  }

  private enrichWorkflowRun(row: Record<string, unknown>, include?: Record<string, unknown>) {
    const copy = clone(row)
    if (include?.steps) {
      const steps = Array.from(this.tables.workflowStepRun.values())
        .filter((s) => s.workflowRunId === row.id)
        .sort((a, b) => Number(a.stepOrder ?? 0) - Number(b.stepOrder ?? 0))
        .map((s) => clone(s))
      copy.steps = steps
    }
    if (include?.job) {
      const job = row.jobId ? this.tables.job.get(String(row.jobId)) : null
      copy.job = job ? clone(job) : null
    }
    if (include?.workflowDefinition) {
      const def = this.tables.workflowDefinition.get(String(row.workflowDefinitionId))
      copy.workflowDefinition = def ? clone(def) : null
    }
    return copy
  }

  private enrichOrganizationMember(row: Record<string, unknown>, include?: Record<string, unknown>) {
    const copy = clone(row)
    if (include?.user) {
      const user = this.tables.user.get(String(row.userId))
      copy.user = user ? clone(user) : null
    }
    if (include?.organization) {
      const org = this.tables.organization.get(String(row.organizationId))
      copy.organization = org ? clone(org) : null
    }
    return copy
  }

  private makeTable(name: string) {
    const getTable = () => this.tables[name]
    const enrich = (row: Record<string, unknown>, include?: Record<string, unknown>) => {
      if (name === 'subscription') return this.enrichSubscription(row, include)
      if (name === 'plan') return this.enrichPlan(row, include)
      if (name === 'workflowRun') return this.enrichWorkflowRun(row, include)
      if (name === 'organizationMember') return this.enrichOrganizationMember(row, include)
      return clone(row)
    }

    return {
      findFirst: async (
        args: {
          where?: Record<string, unknown>
          orderBy?: unknown
          include?: Record<string, unknown>
          select?: Record<string, boolean>
        } = {},
      ) => {
        let rows = Array.from(getTable().values()).filter((r) => matchesWhere(r, args.where))
        rows = sortRows(rows, args.orderBy)
        const hit = rows[0]
        if (!hit) return null
        return args.select ? selectFields(hit, args.select) : enrich(hit, args.include)
      },
      findUnique: async (args: {
        where: Record<string, unknown>
        include?: Record<string, unknown>
        select?: Record<string, boolean>
      }) => {
        const table = getTable()
        let hit: Record<string, unknown> | undefined
        if (typeof args.where.id === 'string' && Object.keys(args.where).length === 1) {
          hit = table.get(args.where.id)
        } else {
          hit = Array.from(table.values()).find((r) => matchesWhere(r, args.where))
        }
        if (!hit) return null
        return args.select ? selectFields(hit, args.select) : enrich(hit, args.include)
      },
      findMany: async (
        args: {
          where?: Record<string, unknown>
          orderBy?: unknown
          take?: number
          include?: Record<string, unknown>
          select?: Record<string, boolean>
        } = {},
      ) => {
        let rows = Array.from(getTable().values()).filter((r) => matchesWhere(r, args.where))
        rows = sortRows(rows, args.orderBy)
        if (typeof args.take === 'number') rows = rows.slice(0, args.take)
        return rows.map((r) => (args.select ? selectFields(r, args.select) : enrich(r, args.include)))
      },
      count: async (args: { where?: Record<string, unknown> } = {}) => {
        return Array.from(getTable().values()).filter((r) => matchesWhere(r, args.where)).length
      },
      create: async (args: { data: Record<string, unknown>; include?: Record<string, unknown> }) => {
        const table = getTable()
        const now = new Date()
        const defaults = clone(DEFAULT_FIELDS[name] ?? {})
        const rawData = clone(args.data)

        // Nested create support for plan.create({ data: { ..., limits: { create: {...} } } })
        let nestedPlanLimit: Record<string, unknown> | null = null
        if (name === 'plan' && rawData.limits && typeof rawData.limits === 'object') {
          const limCreate = (rawData.limits as { create?: Record<string, unknown> }).create
          if (limCreate) nestedPlanLimit = clone(limCreate)
          delete rawData.limits
        }

        let nestedWorkflowSteps: Record<string, unknown>[] | null = null
        if (name === 'workflowRun' && rawData.steps && typeof rawData.steps === 'object') {
          const stepCreate = (rawData.steps as { create?: Record<string, unknown> | Record<string, unknown>[] }).create
          if (Array.isArray(stepCreate)) nestedWorkflowSteps = clone(stepCreate)
          else if (stepCreate) nestedWorkflowSteps = [clone(stepCreate)]
          delete rawData.steps
        }

        const id = (rawData.id as string | undefined) || `${name}_${randomUUID().slice(0, 12)}`
        const row: Record<string, unknown> = {
          ...defaults,
          id,
          createdAt: now,
          updatedAt: now,
          ...(name === 'creditLot' ? { startsAt: now } : {}),
          ...(name === 'auditLog' ? { timestamp: now } : {}),
          ...rawData,
        }
        if (table.has(id)) {
          throw makeUniqueError(name, ['id'])
        }
        this.assertInvariants(name, row)
        table.set(id, row)

        if (nestedPlanLimit) {
          await this.planLimit.create({
            data: { planId: id, ...nestedPlanLimit },
          })
        }
        if (nestedWorkflowSteps) {
          for (const step of nestedWorkflowSteps) {
            await this.workflowStepRun.create({
              data: { workflowRunId: id, ...step },
            })
          }
        }

        return enrich(row, args.include)
      },
      update: async (args: {
        where: Record<string, unknown>
        data: Record<string, unknown>
        include?: Record<string, unknown>
      }) => {
        if (name === 'usageLedger') {
          throw new Error(
            'UsageLedger is immutable: UPDATE is prohibited. Insert a compensating UsageLedger entry instead.',
          )
        }
        const table = getTable()
        const hit =
          typeof args.where.id === 'string' && Object.keys(args.where).length === 1
            ? table.get(args.where.id)
            : Array.from(table.values()).find((r) => matchesWhere(r, args.where))
        if (!hit) throw new Error(`${name}.update record not found`)

        const candidate = clone(hit)
        applyFieldMutation(candidate, args.data)
        candidate.updatedAt = new Date()
        this.assertInvariants(name, candidate, String(hit.id))
        table.set(String(hit.id), candidate)
        return enrich(candidate, args.include)
      },
      updateMany: async (args: { where?: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (name === 'usageLedger') {
          throw new Error(
            'UsageLedger is immutable: UPDATE is prohibited. Insert a compensating UsageLedger entry instead.',
          )
        }
        const table = getTable()
        const hits = Array.from(table.values()).filter((r) => matchesWhere(r, args.where))
        const staged: Array<{ id: string; next: Record<string, unknown> }> = []
        for (const hit of hits) {
          const next = clone(hit)
          applyFieldMutation(next, args.data)
          next.updatedAt = new Date()
          this.assertInvariants(name, next, String(hit.id))
          staged.push({ id: String(hit.id), next })
        }
        for (const s of staged) {
          table.set(s.id, s.next)
        }
        return { count: staged.length }
      },
      delete: async (args: { where: Record<string, unknown> }) => {
        if (name === 'usageLedger') {
          throw new Error(
            'UsageLedger is immutable: DELETE is prohibited. Insert a compensating UsageLedger entry instead.',
          )
        }
        const table = getTable()
        const hit =
          typeof args.where.id === 'string'
            ? table.get(args.where.id)
            : Array.from(table.values()).find((r) => matchesWhere(r, args.where))
        if (!hit) throw new Error(`${name}.delete record not found`)
        table.delete(String(hit.id))
        return clone(hit)
      },
      upsert: async (args: {
        where: Record<string, unknown>
        create: Record<string, unknown>
        update: Record<string, unknown>
        include?: Record<string, unknown>
      }) => {
        if (name === 'usageLedger') {
          throw new Error('UsageLedger is immutable: upsert UPDATE path is prohibited.')
        }
        const table = getTable()
        const existing = Array.from(table.values()).find((r) => matchesWhere(r, args.where))
        if (existing) {
          const candidate = clone(existing)
          applyFieldMutation(candidate, args.update)
          candidate.updatedAt = new Date()
          this.assertInvariants(name, candidate, String(existing.id))
          table.set(String(existing.id), candidate)
          return enrich(candidate, args.include)
        }
        return this.makeTable(name).create({ data: args.create, include: args.include })
      },
      aggregate: async (args: { where?: Record<string, unknown> } = {}) => {
        const rows = Array.from(getTable().values()).filter((r) => matchesWhere(r, args.where))
        let billablePages = 0
        let pagesDelta = 0
        let costInrPaise = 0
        let amountPaidPaise = 0
        let costInrEstimate = 0
        let remainingPages = 0
        let reservedPages = 0
        let consumedPages = 0
        let grantedPages = 0
        for (const r of rows) {
          billablePages += Number(r.billablePages ?? 0)
          pagesDelta += Number(r.pagesDelta ?? 0)
          costInrPaise += Number(r.costInrPaise ?? 0)
          amountPaidPaise += Number(r.amountPaidPaise ?? 0)
          costInrEstimate += Number(r.costInrEstimate ?? 0)
          remainingPages += Number(r.remainingPages ?? 0)
          reservedPages += Number(r.reservedPages ?? 0)
          consumedPages += Number(r.consumedPages ?? 0)
          grantedPages += Number(r.grantedPages ?? 0)
        }
        return {
          _count: rows.length,
          _sum: {
            billablePages,
            pagesDelta,
            costInrPaise,
            amountPaidPaise,
            costInrEstimate,
            remainingPages,
            reservedPages,
            consumedPages,
            grantedPages,
          },
        }
      },
    }
  }

  organization = this.makeTable('organization')
  user = this.makeTable('user')
  organizationMember = this.makeTable('organizationMember')
  organizationInvite = this.makeTable('organizationInvite')
  guestSession = this.makeTable('guestSession')
  template = this.makeTable('template')
  job = this.makeTable('job')
  apiKey = this.makeTable('apiKey')
  webhook = this.makeTable('webhook')
  platformEvent = this.makeTable('platformEvent')
  webhookDelivery = this.makeTable('webhookDelivery')
  workflowDefinition = this.makeTable('workflowDefinition')
  workflowRun = this.makeTable('workflowRun')
  workflowStepRun = this.makeTable('workflowStepRun')
  auditLog = this.makeTable('auditLog')
  usageLedger = this.makeTable('usageLedger')
  plan = this.makeTable('plan')
  planLimit = this.makeTable('planLimit')
  subscription = this.makeTable('subscription')
  creditLot = this.makeTable('creditLot')
  quotaReservation = this.makeTable('quotaReservation')
  paymentEvent = this.makeTable('paymentEvent')
  documentMemory = this.makeTable('documentMemory')

  private snapshotTables(): Record<string, RecordMap> {
    const snap: Record<string, RecordMap> = {}
    for (const [k, map] of Object.entries(this.tables)) {
      const m: RecordMap = new Map()
      for (const [id, row] of map.entries()) {
        m.set(id, clone(row))
      }
      snap[k] = m
    }
    return snap
  }

  async $transaction<T>(
    fn: (tx: FakeDb) => Promise<T>,
    _opts?: { isolationLevel?: string; maxWait?: number; timeout?: number },
  ): Promise<T> {
    if (this.inTx) {
      return fn(this)
    }

    let release!: () => void
    const prev = this.txChain
    this.txChain = new Promise<void>((resolve) => {
      release = resolve
    })
    await prev

    const snapshot = this.snapshotTables()
    this.inTx = true
    try {
      return await fn(this)
    } catch (err) {
      this.tables = snapshot
      throw err
    } finally {
      this.inTx = false
      release()
    }
  }

  async $queryRaw<T = unknown[]>(strings: TemplateStringsArray, ...values: unknown[]): Promise<T> {
    const sql = strings.join('?')
    if (sql.includes('FROM "CreditLot"') && sql.includes('FOR UPDATE')) {
      const orgId = values[0] as string
      const rows = Array.from(this.tables.creditLot.values()).filter(
        (r) => r.organizationId === orgId && r.status === 'active' && Number(r.remainingPages ?? 0) > 0,
      )
      return clone(rows) as unknown as T
    }
    if (sql.includes('FROM "Organization"') && sql.includes('FOR UPDATE')) {
      const orgId = values[0] as string
      const org = this.tables.organization.get(orgId)
      return (org ? [clone(org)] : []) as unknown as T
    }
    if (sql.includes('FROM "GuestSession"') && sql.includes('FOR UPDATE')) {
      const guestId = values[0] as string
      const g = this.tables.guestSession.get(guestId)
      return (g ? [clone(g)] : []) as unknown as T
    }
    return [{ '?column?': 1 }] as unknown as T
  }

  async $queryRawUnsafe<T = unknown[]>(sql: string, ...params: unknown[]): Promise<T> {
    // Support sweepStuckJobs query against FakeDb so stuck-job sweeper tests run end-to-end
    if (sql.includes('FROM "Job"') && sql.includes('INTERVAL')) {
      const mins = Number(params[params.length - 1] ?? 30)
      const activeStatuses = new Set(params.slice(0, params.length - 1).map(String))
      const cutoff = Date.now() - mins * 60_000
      const stuck = Array.from(this.tables.job.values())
        .filter((j) => {
          const st = String(j.status)
          const created = j.createdAt instanceof Date ? j.createdAt.getTime() : 0
          return activeStatuses.has(st) && created < cutoff
        })
        .map((j) => ({
          id: String(j.id),
          status: String(j.status),
          organizationId: (j.organizationId as string | null) ?? null,
        }))
      return stuck as unknown as T
    }
    return [] as unknown as T
  }

  async $executeRaw(_strings: TemplateStringsArray, ..._values: unknown[]): Promise<number> {
    return 1
  }
}

export const fakeDb = new FakeDb()
export const db = fakeDb
