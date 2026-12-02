import { NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { requireSession } from '@/backend/session'

const FAIL_QUARANTINE = 5
const MIN_SUCCESS_RATIO = 0.4

function isQuarantined(successCount: number, failCount: number): boolean {
  if (failCount < FAIL_QUARANTINE) return false
  const total = successCount + failCount
  if (total <= 0) return true
  return successCount / total < MIN_SUCCESS_RATIO
}

/**
 * Read-only Document Memory listing for the signed-in organization.
 * Never exposes raw document contents — only fingerprints, counts, and rule field names.
 */
export async function GET() {
  const session = await requireSession()
  if (!session) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' } }, { status: 401 })
  }

  const orgId = session.user.organizationId!
  const rows = await db.documentMemory.findMany({
    where: { organizationId: orgId },
    orderBy: [{ lastSeenAt: 'desc' }],
    take: 50,
  })

  const memories = rows.map((row) => {
    let ruleFields: string[] = []
    let ruleCount = 0
    try {
      const rules = row.rulesJson ? JSON.parse(row.rulesJson) : []
      if (Array.isArray(rules)) {
        ruleCount = rules.length
        ruleFields = rules
          .map((r: { field?: string }) => r?.field)
          .filter((f): f is string => typeof f === 'string')
      }
    } catch {
      ruleFields = []
    }
    const quarantined = isQuarantined(row.successCount, row.failCount)
    return {
      id: row.id,
      fingerprint: row.fingerprint.slice(0, 12) + '…',
      doc_type: row.docType,
      template_id: row.templateId,
      rule_count: ruleCount,
      rule_fields: ruleFields,
      success_count: row.successCount,
      fail_count: row.failCount,
      quarantined,
      status: quarantined ? 'quarantined' : row.failCount > 0 ? 'degraded' : 'active',
      last_seen_at: row.lastSeenAt,
      created_at: row.createdAt,
    }
  })

  return NextResponse.json({
    memories,
    note: 'Document Memory is an optimisation layer. Published template rules always take priority. Quarantined rules are skipped automatically.',
  })
}
