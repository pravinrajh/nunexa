import { createHash, randomBytes } from 'crypto'
import { db } from '@/backend/db'

export type PlatformEventType =
  | 'document.uploaded'
  | 'document.classified'
  | 'extraction.started'
  | 'extraction.completed'
  | 'extraction.failed'
  | 'extraction.review_required'
  | 'validation.completed'
  | 'workflow.started'
  | 'workflow.completed'
  | 'workflow.failed'
  | 'export.completed'
  | 'usage.limit_reached'
  | 'subscription.updated'

export function eventIdempotencyKey(parts: string[]): string {
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 40)
}

/**
 * Record a durable platform event. Idempotent on idempotencyKey.
 * Does not deliver webhooks — callers enqueue deliveries separately.
 */
export async function recordPlatformEvent(opts: {
  organizationId?: string | null
  jobId?: string | null
  workflowRunId?: string | null
  eventType: PlatformEventType | string
  payload: Record<string, unknown>
  idempotencyKey: string
  eventVersion?: number
}): Promise<{ id: string; created: boolean }> {
  const existing = await db.platformEvent.findUnique({
    where: { idempotencyKey: opts.idempotencyKey },
    select: { id: true },
  })
  if (existing) return { id: existing.id, created: false }

  // Strip potentially sensitive preview text from payloads
  const safePayload = { ...opts.payload }
  delete safePayload.preview_markdown
  delete safePayload.previewMarkdown
  delete safePayload.storage_key
  delete safePayload.storageKey

  try {
    const row = await db.platformEvent.create({
      data: {
        id: `pevt_${randomBytes(12).toString('hex')}`,
        organizationId: opts.organizationId ?? null,
        jobId: opts.jobId ?? null,
        workflowRunId: opts.workflowRunId ?? null,
        eventType: opts.eventType,
        eventVersion: opts.eventVersion ?? 1,
        idempotencyKey: opts.idempotencyKey,
        payloadJson: JSON.stringify(safePayload),
      },
    })
    return { id: row.id, created: true }
  } catch (err) {
    // Unique race
    const again = await db.platformEvent.findUnique({
      where: { idempotencyKey: opts.idempotencyKey },
      select: { id: true },
    })
    if (again) return { id: again.id, created: false }
    throw err
  }
}
