import { unlink } from 'fs/promises'
import path from 'path'
import { db } from '@/backend/db'

const STUCK_MINUTES = Number(process.env.STUCK_JOB_MINUTES || 30)
/** Keep originals after extract so users can re-run fields; purge after this many hours. */
const ORIGINAL_TTL_HOURS = Number(process.env.ORIGINAL_TTL_HOURS || 24)
const ACTIVE = ['queued', 'processing', 'classifying', 'parsing', 'queued_extract', 'extracting']

function uploadRoot() {
  const raw = process.env.LOCAL_UPLOAD_DIR || './.tmp/uploads'
  return path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), '../..', raw)
}

/** Mark long-running jobs as failed (uses DB clock to avoid TZ skew). */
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
    if (job.organizationId) {
      await db.auditLog.create({
        data: {
          organizationId: job.organizationId,
          actorType: 'system',
          action: 'job.stuck_swept',
          resourceType: 'job',
          resourceId: job.id,
          metadataJson: JSON.stringify({ previous_status: job.status }),
        },
      })
    }
    updated += 1
  }
  return { scanned: stuck.length, updated, older_than_minutes: mins }
}

/** Clear extracted payloads past retention (keep job shell for audit). */
export async function purgeExpiredExtractions() {
  const now = new Date()
  const due = await db.job.findMany({
    where: {
      OR: [
        { retentionUntil: { lte: now } },
        {
          AND: [
            { completedAt: { not: null } },
            { extractedJson: { not: null } },
            // fallback: completed > 90d ago with null retentionUntil
            { retentionUntil: null, completedAt: { lte: new Date(Date.now() - 90 * 86400_000) } },
          ],
        },
      ],
    },
    select: { id: true, organizationId: true, extractedJson: true },
    take: 500,
  })

  let purged = 0
  for (const job of due) {
    if (!job.extractedJson) continue
    await db.job.update({
      where: { id: job.id },
      data: {
        extractedJson: null,
        confidenceJson: null,
        previewMarkdown: null,
        detectedFieldsJson: null,
        classificationJson: null,
        customFieldAttemptsJson: null,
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
        },
      })
    }
    purged += 1
  }
  return { candidates: due.length, purged }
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
    const full = path.join(uploadRoot(), job.storageKey)
    try {
      await unlink(full)
    } catch {
      /* already gone */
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
