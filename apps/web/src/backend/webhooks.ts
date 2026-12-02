import { createHmac, randomBytes } from 'crypto'
import { eventIdempotencyKey, recordPlatformEvent } from '@/backend/events'
import { enqueueWebhookDeliveries, processWebhookDeliveryBatch } from '@/backend/webhook-outbox'
import { logger } from '@/backend/logger'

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
  | 'document.uploaded'
  | 'workflow.started'
  | 'workflow.completed'
  | 'workflow.failed'

/**
 * Durable event + webhook outbox. Attempts immediate drain of a small batch.
 * Never throws to callers — delivery failures are retried by ops.
 */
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
  workflowRunId?: string | null
}) {
  const bodyObj = {
    event: opts.event,
    event_version: 1,
    job_id: opts.jobId,
    template_id: opts.templateId ?? null,
    organization_id: opts.organizationId,
    workflow_run_id: opts.workflowRunId ?? null,
    classification: opts.classification ?? null,
    // Prefer not to send full confidence meta blobs
    data: opts.data ?? null,
    confidence: sanitizeConfidence(opts.confidence),
    warnings: opts.warnings ?? [],
    error: opts.error ?? null,
  }

  const idempotencyKey = eventIdempotencyKey([
    opts.organizationId,
    opts.jobId,
    opts.event,
    opts.workflowRunId || '',
    String((opts.error?.code || '') + (opts.templateId || '')),
  ])

  try {
    const recorded = await recordPlatformEvent({
      organizationId: opts.organizationId,
      jobId: opts.jobId,
      workflowRunId: opts.workflowRunId,
      eventType: opts.event,
      payload: bodyObj,
      idempotencyKey,
    })

    // Only enqueue when the durable event is new — prevents duplicate deliveries on retries
    if (recorded.created) {
      await enqueueWebhookDeliveries({
        organizationId: opts.organizationId,
        platformEventId: recorded.id,
        eventType: opts.event,
        payload: bodyObj,
        overrideUrl: opts.overrideUrl,
      })
    }

    // Best-effort immediate delivery (bounded)
    await processWebhookDeliveryBatch(10)
  } catch (err) {
    logger.error('webhook_outbox_enqueue_failed', {
      organization_id: opts.organizationId,
      job_id: opts.jobId,
      event: opts.event,
      error: { name: err instanceof Error ? err.name : 'Error', message: err instanceof Error ? err.message : String(err) },
    })
  }
}

function sanitizeConfidence(confidence: unknown): unknown {
  if (!confidence || typeof confidence !== 'object' || Array.isArray(confidence)) return confidence
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(confidence as Record<string, unknown>)) {
    if (k.startsWith('_')) continue
    if (typeof v === 'number') out[k] = v
  }
  return out
}

export function serializeWebhook(row: {
  id: string
  url: string
  secret: string | null
  events: string
  status: string
  consecutiveFailures?: number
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
    consecutive_failures: row.consecutiveFailures ?? 0,
    last_triggered_at: row.lastTriggeredAt,
    last_response_code: row.lastResponseCode,
    created_at: row.createdAt,
  }
}
