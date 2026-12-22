import { db } from '@/backend/db'
import { releaseQuotaReservation } from '@/backend/quota'
import { deleteStorageObjectWithFallback } from '@/backend/storage'

const STUCK_MINUTES = Number(process.env.STUCK_JOB_MINUTES || 30)
/** Keep originals after extract so users can re-run fields; purge after this many hours. */
const ORIGINAL_TTL_HOURS = Number(process.env.ORIGINAL_TTL_HOURS || 24)
const ACTIVE = ['uploading', 'queued', 'processing', 'classifying', 'parsing', 'queued_extract', 'extracting']

/** Mark long-running jobs as failed (uses DB clock to avoid TZ skew) and release held quota reservations. */
export async function sweepStuckJobs(olderThanMinutes = STUCK_MINUTES) {
  const mins = Math.max(1, Math.floor(olderThanMinutes))
  // timestamp without time zone — compare with Postgres NOW() to avoid Node TZ skew
  const stuck = await db.$queryRawUnsafe<
    Array<{ id: string; status: string; organizationId: string | null }>
  >(
    `SELECT id, status, "organizationId"
     FROM "Job"
     WHERE status IN (${ACTIVE.map((_, i) => `$${i + 1}`).join(',')})
       AND "createdAt" < (NOW() - ($${ACTIVE.length + 1}::int * INTERVAL '1 minute'))
     ORDER BY "createdAt" ASC
     LIMIT 200`,
    ...ACTIVE,
    mins,
  )

  let updated = 0
  let reservationsReleased = 0
  for (const job of stuck) {
    await db.job.update({
      where: { id: job.id },
      data: {
        status: 'failed',
        stage: 'stuck_sweeper',
        errorCode: 'STUCK_JOB',
        errorMessage: `Job stuck in ${job.status} > ${mins}m; marked failed by sweeper`,
        completedAt: new Date(),
      },
    })
    const rel = await releaseQuotaReservation({
      jobId: job.id,
      reason: 'STUCK_JOB',
    })
    if (!rel.alreadyReleased) {
      reservationsReleased += 1
    }
    if (job.organizationId) {
      await db.auditLog.create({
        data: {
          organizationId: job.organizationId,
          actorType: 'system',
          action: 'job.stuck_swept',
          resourceType: 'job',
          resourceId: job.id,
          metadataJson: JSON.stringify({
            previous_status: job.status,
            quota_released: !rel.alreadyReleased,
          }),
        },
      })
    }
    updated += 1
  }
  return {
    scanned: stuck.length,
    updated,
    reservations_released: reservationsReleased,
    older_than_minutes: mins,
  }
}

/** Clear extracted payloads and any lingering stored originals past retention (keep job shell for audit). */
export async function purgeExpiredExtractions() {
  const now = new Date()
  const fallbackCutoff = new Date(Date.now() - 90 * 86400_000)
  const due = await db.job.findMany({
    where: {
      OR: [
        { retentionUntil: { lte: now } },
        {
          AND: [
            { completedAt: { not: null } },
            { extractedJson: { not: null } },
            { retentionUntil: null, completedAt: { lte: fallbackCutoff } },
          ],
        },
      ],
    },
    select: {
      id: true,
      organizationId: true,
      extractedJson: true,
      storageKey: true,
      originalDeletedAt: true,
    },
    take: 500,
  })

  let purged = 0
  let originalsDeleted = 0
  for (const job of due) {
    const hasExtracted = Boolean(job.extractedJson)
    const hasLingeringOriginal =
      !job.originalDeletedAt && Boolean(job.storageKey) && job.storageKey !== 'pending'
    if (!hasExtracted && !hasLingeringOriginal) continue

    let deletedOriginalNow = false
    if (hasLingeringOriginal) {
      deletedOriginalNow = await deleteStorageObjectWithFallback(job.storageKey).catch(() => false)
      if (deletedOriginalNow) originalsDeleted += 1
    }

    await db.job.update({
      where: { id: job.id },
      data: {
        extractedJson: null,
        confidenceJson: null,
        previewMarkdown: null,
        detectedFieldsJson: null,
        classificationJson: null,
        customFieldAttemptsJson: null,
        ...(hasLingeringOriginal ? { originalDeletedAt: new Date() } : {}),
      },
    })
    if (job.organizationId) {
      await db.auditLog.create({
        data: {
          organizationId: job.organizationId,
          actorType: 'system',
          action: 'job.retention_purged',
          resourceType: 'job',
          resourceId: job.id,
          metadataJson: JSON.stringify({ deleted_original: deletedOriginalNow }),
        },
      })
    }
    purged += 1
  }
  return { candidates: due.length, purged, originals_deleted: originalsDeleted }
}

export async function setJobRetention(jobId: string, organizationId: string | null | undefined) {
  let days = 90
  if (organizationId) {
    const org = await db.organization.findUnique({ where: { id: organizationId } })
    if (org?.retentionDays) days = org.retentionDays
  }
  const retentionUntil = new Date(Date.now() + days * 86400_000)
  await db.job.update({ where: { id: jobId }, data: { retentionUntil } })
  return retentionUntil
}

/** Safe delayed delete of original binaries after extract (default 24h). */
export async function purgeExpiredOriginals(olderThanHours = ORIGINAL_TTL_HOURS) {
  const hours = Math.max(1, Math.floor(olderThanHours))
  const cutoff = new Date(Date.now() - hours * 3600_000)
  const due = await db.job.findMany({
    where: {
      originalDeletedAt: null,
      completedAt: { lte: cutoff },
      status: { in: ['completed', 'review_required', 'failed'] },
    },
    select: { id: true, storageKey: true, organizationId: true },
    take: 200,
  })

  let deleted = 0
  for (const job of due) {
    if (!job.storageKey) continue
    if (job.storageKey !== 'pending') {
      // Provider-aware delete (local disk or object storage); already-gone objects are fine.
      await deleteStorageObjectWithFallback(job.storageKey).catch(() => false)
    }
    await db.job.update({
      where: { id: job.id },
      data: { originalDeletedAt: new Date() },
    })
    if (job.organizationId) {
      await db.auditLog.create({
        data: {
          organizationId: job.organizationId,
          actorType: 'system',
          action: 'job.original_purged',
          resourceType: 'job',
          resourceId: job.id,
          metadataJson: JSON.stringify({ after_hours: hours }),
        },
      })
    }
    deleted += 1
  }
  return { candidates: due.length, deleted, older_than_hours: hours }
}
