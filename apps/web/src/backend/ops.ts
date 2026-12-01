import { db } from '@/backend/db'

const STUCK_MINUTES = Number(process.env.STUCK_JOB_MINUTES || 30)
const ACTIVE = ['queued', 'processing', 'classifying', 'parsing', 'queued_extract', 'extracting']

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
