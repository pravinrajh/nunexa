/** Lightweight job counters for dashboards (org-scoped). */
import { db } from '@/backend/db'

export async function getOrgJobStats(organizationId: string) {
  const [total, completed, failed, awaiting, processing] = await Promise.all([
    db.job.count({ where: { organizationId, guestSessionId: null } }),
    db.job.count({ where: { organizationId, guestSessionId: null, status: 'completed' } }),
    db.job.count({
      where: { organizationId, guestSessionId: null, status: { in: ['failed', 'canceled', 'cancelled'] } },
    }),
    db.job.count({ where: { organizationId, guestSessionId: null, status: 'awaiting_selection' } }),
    db.job.count({
      where: {
        organizationId,
        guestSessionId: null,
        status: { in: ['uploading', 'queued', 'processing', 'classifying', 'parsing', 'queued_extract', 'extracting'] },
      },
    }),
  ])

  const recent = await db.job.findMany({
    where: { organizationId, guestSessionId: null },
    orderBy: { createdAt: 'desc' },
    take: 8,
    select: {
      id: true,
      fileName: true,
      status: true,
      stage: true,
      pageCount: true,
      createdAt: true,
      completedAt: true,
      errorCode: true,
      classificationJson: true,
    },
  })

  const docTypes: Record<string, number> = {}
  for (const job of recent) {
    try {
      const c = job.classificationJson ? JSON.parse(job.classificationJson) : null
      const t = typeof c?.doc_type === 'string' ? c.doc_type : 'unknown'
      docTypes[t] = (docTypes[t] || 0) + 1
    } catch {
      docTypes.unknown = (docTypes.unknown || 0) + 1
    }
  }

  const successRate = total > 0 ? Math.round((completed / total) * 100) : null

  return {
    total,
    completed,
    failed,
    awaiting_review: awaiting,
    processing,
    success_rate_pct: successRate,
    recent: recent.map((j) => ({
      id: j.id,
      file_name: j.fileName,
      status: j.status,
      stage: j.stage,
      page_count: j.pageCount,
      created_at: j.createdAt,
      completed_at: j.completedAt,
      error_code: j.errorCode,
    })),
    doc_type_sample: docTypes,
  }
}
