/**
 * Document / account retention helpers (Phase 6).
 * Soft-delete originals and extracted payloads while preserving financial/audit shells.
 */

import { db } from '@/backend/db'
import { deleteStorageObjectWithFallback } from '@/backend/storage'

const MIN_RETENTION_DAYS = 1
const MAX_RETENTION_DAYS = 3650

export function clampRetentionDays(days: number): number {
  if (!Number.isFinite(days)) return 90
  return Math.min(MAX_RETENTION_DAYS, Math.max(MIN_RETENTION_DAYS, Math.floor(days)))
}

/** Soft-delete a job's original + extracted payload (org-scoped). Keeps job row for audit. */
export async function softDeleteJobContent(opts: {
  jobId: string
  organizationId: string
  actorUserId?: string | null
  reason?: string
}): Promise<{ ok: true; original_deleted: boolean } | { ok: false; code: string; message: string }> {
  const job = await db.job.findFirst({
    where: { id: opts.jobId, organizationId: opts.organizationId, guestSessionId: null },
  })
  if (!job) return { ok: false, code: 'NOT_FOUND', message: 'Job not found' }

  let originalDeleted = false
  if (job.storageKey && job.storageKey !== 'pending' && !job.originalDeletedAt) {
    originalDeleted = await deleteStorageObjectWithFallback(job.storageKey).catch(() => false)
  }

  await db.job.update({
    where: { id: job.id },
    data: {
      extractedJson: null,
      confidenceJson: null,
      classificationJson: null,
      validationJson: null,
      previewMarkdown: null,
      processingMetricsJson: null,
      detectedFieldsJson: null,
      selectedFieldsJson: null,
      ...(originalDeleted || job.originalDeletedAt
        ? {
            originalDeletedAt: job.originalDeletedAt ?? new Date(),
            storageKey: 'deleted',
          }
        : {}),
      retentionUntil: new Date(), // eligible for purge sweeper immediately for residual fields
    },
  })

  await db.auditLog.create({
    data: {
      organizationId: opts.organizationId,
      actorId: opts.actorUserId ?? null,
      actorType: opts.actorUserId ? 'user' : 'system',
      action: 'job.content_soft_deleted',
      resourceType: 'job',
      resourceId: job.id,
      metadataJson: JSON.stringify({
        reason: opts.reason || 'user_request',
        original_deleted: originalDeleted || Boolean(job.originalDeletedAt),
      }),
    },
  })

  return { ok: true, original_deleted: originalDeleted || Boolean(job.originalDeletedAt) }
}

export async function updateOrgRetentionDays(organizationId: string, days: number) {
  const retentionDays = clampRetentionDays(days)
  return db.organization.update({
    where: { id: organizationId },
    data: { retentionDays },
  })
}
