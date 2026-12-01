import { createHmac, randomBytes } from 'crypto'
import { db } from '@/backend/db'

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
  const timestamp = Math.floor(Date.now() / 1000)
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
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Timestamp': String(timestamp),
      'User-Agent': 'Nunexa-Webhooks/1.0',
    }
    if (t.secret) {
      headers['X-Signature'] = signWebhookPayload(t.secret, timestamp, rawBody)
    }
    let code = 0
    try {
      const res = await fetch(t.url, {
        method: 'POST',
        headers,
        body: rawBody,
        signal: AbortSignal.timeout(10_000),
      })
      code = res.status
    } catch {
      code = 0
    }
    if (t.id) {
      await db.webhook.update({
        where: { id: t.id },
        data: { lastTriggeredAt: new Date(), lastResponseCode: code || null },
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
