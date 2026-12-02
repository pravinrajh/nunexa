import { createHmac, randomBytes } from 'crypto'
import { db } from '@/backend/db'

const MAX_ATTEMPTS = 3
const BACKOFF_MS = [0, 800, 2500]

export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(24).toString('base64url')}`
}

export function signWebhookPayload(secret: string, timestamp: number, rawBody: string): string {
  const mac = createHmac('sha256', secret)
  mac.update(`${timestamp}.${rawBody}`)
  return `sha256=${mac.digest('hex')}`
}

export type WebhookEventName =
  | 'extraction.completed'
  | 'extraction.failed'
  | 'extraction.review_required'

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function postOnce(
  url: string,
  rawBody: string,
  headers: Record<string, string>,
): Promise<{ code: number; error?: string }> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: rawBody,
      signal: AbortSignal.timeout(10_000),
    })
    return { code: res.status }
  } catch (e) {
    return { code: 0, error: e instanceof Error ? e.message.slice(0, 200) : 'delivery_failed' }
  }
}

export async function deliverJobWebhooks(opts: {
  organizationId: string
  jobId: string
  event: WebhookEventName
  templateId?: string | null
  overrideUrl?: string | null
  classification?: unknown
  data?: unknown
  confidence?: unknown
  warnings?: string[]
  error?: { code?: string | null; message?: string | null }
}) {
  const bodyObj = {
    event: opts.event,
    job_id: opts.jobId,
    template_id: opts.templateId ?? null,
    organization_id: opts.organizationId,
    classification: opts.classification ?? null,
    data: opts.data ?? null,
    confidence: opts.confidence ?? null,
    warnings: opts.warnings ?? [],
    error: opts.error ?? null,
  }
  const rawBody = JSON.stringify(bodyObj)

  const hooks = await db.webhook.findMany({
    where: { organizationId: opts.organizationId, status: 'active' },
  })

  const targets: Array<{ url: string; secret: string | null; id?: string }> = []
  if (opts.overrideUrl) {
    targets.push({ url: opts.overrideUrl, secret: null })
  }
  for (const h of hooks) {
    const events = (h.events || '').split(',').map((e) => e.trim())
    if (!events.includes(opts.event) && !events.includes('*')) continue
    targets.push({ url: h.url, secret: h.secret, id: h.id })
  }

  for (const t of targets) {
    let delivered = false
    let lastCode = 0
    let lastError: string | undefined

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const wait = BACKOFF_MS[attempt - 1] ?? 2500
      if (wait > 0) await sleep(wait)

      const timestamp = Math.floor(Date.now() / 1000)
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Timestamp': String(timestamp),
        'X-Attempt': String(attempt),
        'User-Agent': 'Nunexa-Webhooks/1.1',
      }
      if (t.secret) {
        headers['X-Signature'] = signWebhookPayload(t.secret, timestamp, rawBody)
      }

      const result = await postOnce(t.url, rawBody, headers)
      lastCode = result.code
      lastError = result.error
      const ok = result.code >= 200 && result.code < 300

      await db.webhookDelivery.create({
        data: {
          organizationId: opts.organizationId,
          webhookId: t.id ?? null,
          jobId: opts.jobId,
          event: opts.event,
          url: t.url,
          attempt,
          responseCode: result.code || null,
          status: ok ? 'delivered' : 'failed',
          errorMessage: ok ? null : result.error ?? `HTTP ${result.code || 0}`,
        },
      })

      if (ok) {
        delivered = true
        break
      }
    }

    if (t.id) {
      await db.webhook.update({
        where: { id: t.id },
        data: {
          lastTriggeredAt: new Date(),
          lastResponseCode: lastCode || null,
        },
      })
    }

    if (!delivered && opts.organizationId) {
      await db.auditLog.create({
        data: {
          organizationId: opts.organizationId,
          actorType: 'system',
          action: 'webhook.delivery_failed',
          resourceType: 'job',
          resourceId: opts.jobId,
          metadataJson: JSON.stringify({
            url: t.url,
            event: opts.event,
            last_response_code: lastCode,
            error: lastError ?? null,
            attempts: MAX_ATTEMPTS,
          }),
        },
      })
    }
  }
}

export function serializeWebhook(row: {
  id: string
  url: string
  secret: string | null
  events: string
  status: string
  lastTriggeredAt: Date | null
  lastResponseCode: number | null
  createdAt: Date
}) {
  return {
    id: row.id,
    url: row.url,
    events: row.events.split(',').map((e) => e.trim()).filter(Boolean),
    status: row.status,
    has_secret: Boolean(row.secret),
    last_triggered_at: row.lastTriggeredAt,
    last_response_code: row.lastResponseCode,
    created_at: row.createdAt,
  }
}
