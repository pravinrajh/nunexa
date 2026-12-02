import { randomBytes } from 'crypto'
import { db } from '@/backend/db'
import { deliverSafeWebhook } from '@/backend/ssrf'
import { signWebhookPayload } from '@/backend/webhooks'
import { logger } from '@/backend/logger'

const MAX_CONSECUTIVE_FAILURES = Number(process.env.WEBHOOK_DISABLE_AFTER_FAILURES || 8)

function backoffSeconds(attempt: number): number {
  // 1m, 2m, 4m, 8m, 16m (capped)
  return Math.min(60 * 2 ** Math.max(0, attempt - 1), 60 * 30)
}

export async function enqueueWebhookDeliveries(opts: {
  organizationId: string
  platformEventId: string
  eventType: string
  payload: Record<string, unknown>
  overrideUrl?: string | null
}): Promise<number> {
  const rawBody = JSON.stringify(opts.payload)
  const hooks = await db.webhook.findMany({
    where: { organizationId: opts.organizationId, status: 'active' },
  })

  const targets: Array<{ url: string; webhookId: string | null; secret: string | null }> = []
  if (opts.overrideUrl) {
    targets.push({ url: opts.overrideUrl, webhookId: null, secret: null })
  }
  for (const h of hooks) {
    const events = (h.events || '').split(',').map((e) => e.trim())
    if (!events.includes(opts.eventType) && !events.includes('*')) continue
    targets.push({ url: h.url, webhookId: h.id, secret: h.secret })
  }

  let created = 0
  for (const t of targets) {
    await db.webhookDelivery.create({
      data: {
        id: `whdel_${randomBytes(12).toString('hex')}`,
        organizationId: opts.organizationId,
        webhookId: t.webhookId,
        platformEventId: opts.platformEventId,
        jobId: typeof opts.payload.job_id === 'string' ? opts.payload.job_id : null,
        eventType: opts.eventType,
        targetUrl: t.url,
        payloadJson: rawBody,
        status: 'pending',
        nextAttemptAt: new Date(),
      },
    })
    created += 1
  }
  return created
}

export async function processWebhookDeliveryBatch(limit = 25): Promise<{
  attempted: number
  delivered: number
  failed: number
  dead: number
}> {
  const now = new Date()
  const due = await db.webhookDelivery.findMany({
    where: {
      status: { in: ['pending', 'failed'] },
      nextAttemptAt: { lte: now },
      attemptCount: { lt: 5 },
    },
    orderBy: { nextAttemptAt: 'asc' },
    take: Math.max(1, Math.min(limit, 100)),
  })

  let delivered = 0
  let failed = 0
  let dead = 0

  for (const row of due) {
    const result = await attemptDelivery(row.id)
    if (result === 'delivered') delivered += 1
    else if (result === 'dead') dead += 1
    else failed += 1
  }

  return { attempted: due.length, delivered, failed, dead }
}

async function attemptDelivery(deliveryId: string): Promise<'delivered' | 'failed' | 'dead'> {
  const row = await db.webhookDelivery.findUnique({ where: { id: deliveryId } })
  if (!row) return 'dead'
  if (row.status === 'delivered' || row.status === 'dead') return row.status === 'delivered' ? 'delivered' : 'dead'

  const attempt = row.attemptCount + 1
  await db.webhookDelivery.update({
    where: { id: row.id },
    data: { status: 'delivering', attemptCount: attempt, lastAttemptAt: new Date() },
  })

  const timestamp = Math.floor(Date.now() / 1000)
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Timestamp': String(timestamp),
    'X-Attempt': String(attempt),
    'X-Event-Type': row.eventType,
    'X-Delivery-Id': row.id,
    'User-Agent': 'Nunexa-Webhooks/1.0',
  }

  let secret: string | null = null
  if (row.webhookId) {
    const hook = await db.webhook.findUnique({ where: { id: row.webhookId }, select: { secret: true, status: true } })
    if (hook?.status === 'disabled') {
      await db.webhookDelivery.update({
        where: { id: row.id },
        data: { status: 'dead', lastError: 'webhook_disabled' },
      })
      return 'dead'
    }
    secret = hook?.secret ?? null
  }
  if (secret) {
    headers['X-Signature'] = signWebhookPayload(secret, timestamp, row.payloadJson)
  }

  let code = 0
  let errMsg: string | null = null
  try {
    const res = await deliverSafeWebhook(row.targetUrl, {
      headers,
      body: row.payloadJson,
      timeoutMs: 10_000,
    })
    code = res.blockedRedirect ? 0 : res.status
    if (res.blockedRedirect) errMsg = 'ssrf_or_redirect_blocked'
  } catch (e) {
    code = 0
    errMsg = e instanceof Error ? e.message.slice(0, 200) : 'delivery_error'
  }

  const ok = code >= 200 && code < 300
  if (ok) {
    await db.webhookDelivery.update({
      where: { id: row.id },
      data: {
        status: 'delivered',
        lastStatusCode: code,
        lastError: null,
        deliveredAt: new Date(),
      },
    })
    if (row.webhookId) {
      await db.webhook.update({
        where: { id: row.webhookId },
        data: {
          lastTriggeredAt: new Date(),
          lastResponseCode: code,
          consecutiveFailures: 0,
        },
      })
    }
    return 'delivered'
  }

  const exhausted = attempt >= row.maxAttempts
  const next = exhausted
    ? null
    : new Date(Date.now() + backoffSeconds(attempt) * 1000)

  await db.webhookDelivery.update({
    where: { id: row.id },
    data: {
      status: exhausted ? 'dead' : 'failed',
      lastStatusCode: code || null,
      lastError: errMsg || `http_${code || 0}`,
      nextAttemptAt: next ?? undefined,
    },
  })

  if (exhausted) {
    await db.auditLog
      .create({
        data: {
          organizationId: row.organizationId,
          actorType: 'system',
          action: 'webhook.delivery_failed',
          resourceType: 'job',
          resourceId: row.jobId ?? row.id,
          metadataJson: JSON.stringify({
            url: row.targetUrl,
            event: row.eventType,
            last_response_code: code || null,
            error: errMsg || `http_${code || 0}`,
            attempts: attempt,
          }),
        },
      })
      .catch(() => null)
  }

  if (row.webhookId) {
    const updated = await db.webhook.update({
      where: { id: row.webhookId },
      data: {
        lastTriggeredAt: new Date(),
        lastResponseCode: code || null,
        consecutiveFailures: { increment: 1 },
      },
    })
    if (updated.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES && updated.status === 'active') {
      await db.webhook.update({
        where: { id: row.webhookId },
        data: { status: 'disabled' },
      })
      logger.warn('webhook_auto_disabled', {
        organization_id: row.organizationId,
        webhook_id: row.webhookId,
        consecutive_failures: updated.consecutiveFailures,
      })
    }
  }

  return exhausted ? 'dead' : 'failed'
}

export async function retryWebhookDelivery(deliveryId: string, organizationId: string) {
  const row = await db.webhookDelivery.findFirst({
    where: { id: deliveryId, organizationId },
  })
  if (!row) return null
  if (row.status === 'delivered') return row
  await db.webhookDelivery.update({
    where: { id: row.id },
    data: {
      status: 'pending',
      nextAttemptAt: new Date(),
      lastError: null,
      // reset attempts budget partially — keep count but allow one more wave
      maxAttempts: Math.max(row.maxAttempts, row.attemptCount + 3),
    },
  })
  return attemptDelivery(row.id)
}
