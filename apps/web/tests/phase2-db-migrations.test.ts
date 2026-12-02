import './test-harness'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { inspectConstraintDuplicates } from '@/backend/db-audit'

function findRepoRoot(): string {
  for (const start of [process.cwd(), __dirname]) {
    let cur = start
    for (let i = 0; i < 6; i++) {
      if (fs.existsSync(path.join(cur, 'prisma', 'schema.prisma'))) return cur
      cur = path.dirname(cur)
    }
  }
  throw new Error('Could not locate repo root containing prisma/schema.prisma')
}

const ROOT_DIR = findRepoRoot()
const MIGRATIONS_DIR = path.join(ROOT_DIR, 'prisma', 'migrations')

describe('Phase 2 WS4: Database migration foundation & duplicate audit', () => {
  it('has lockfile, baseline, and non-destructive reliability index migration', () => {
  const lockPath = path.join(MIGRATIONS_DIR, 'migration_lock.toml')
  const baselinePath = path.join(MIGRATIONS_DIR, '20261202000000_init_baseline', 'migration.sql')
  const indexPath = path.join(MIGRATIONS_DIR, '20261202000001_reliability_indexes', 'migration.sql')

  assert.equal(fs.existsSync(lockPath), true, 'migration_lock.toml must exist')
  assert.match(fs.readFileSync(lockPath, 'utf8'), /provider = "postgresql"/)

  assert.equal(fs.existsSync(baselinePath), true, 'baseline migration.sql must exist')
  const baselineSql = fs.readFileSync(baselinePath, 'utf8')
  for (const table of [
    '"User"',
    '"Organization"',
    '"OrganizationMember"',
    '"GuestSession"',
    '"Template"',
    '"Job"',
    '"ApiKey"',
    '"Webhook"',
    '"AuditLog"',
    '"DocumentMemory"',
    '"UsageLedger"',
    '"Plan"',
    '"PlanLimit"',
    '"Subscription"',
  ]) {
    assert.ok(baselineSql.includes(`CREATE TABLE ${table}`), `baseline missing table ${table}`)
  }

  assert.equal(fs.existsSync(indexPath), true, 'reliability index migration.sql must exist')
  const indexSql = fs.readFileSync(indexPath, 'utf8')

  // Must never contain destructive operations
  assert.equal(/\b(DROP\s+TABLE|TRUNCATE|DELETE\s+FROM|ALTER\s+TABLE\s+.*\s+DROP)\b/i.test(indexSql), false)

  // Verify every new index matches schema.prisma expectations
  const expectedIndexes = [
    'Job_status_createdAt_idx',
    'Job_organizationId_createdAt_idx',
    'Job_organizationId_channel_createdAt_idx',
    'Job_guestSessionId_idx',
    'Job_retentionUntil_idx',
    'Job_completedAt_idx',
    'Subscription_organizationId_status_createdAt_idx',
  ]
  const schemaText = fs.readFileSync(path.join(ROOT_DIR, 'prisma', 'schema.prisma'), 'utf8')
  for (const idxName of expectedIndexes) {
    assert.ok(indexSql.includes(`CREATE INDEX IF NOT EXISTS "${idxName}"`), `missing index ${idxName}`)
  }
  assert.ok(schemaText.includes('@@index([status, createdAt])'))
  assert.ok(schemaText.includes('@@index([organizationId, channel, createdAt])'))
  assert.ok(schemaText.includes('@@index([retentionUntil])'))
  assert.ok(schemaText.includes('@@index([organizationId, status, createdAt])'))
  })

  it('reports clean vs duplicate UsageLedger.jobId and ApiKey.keyPrefix before uniqueness migration', async () => {
  const cleanReport = await inspectConstraintDuplicates({
    usageLedger: {
      async findMany() {
        return [
          { id: 'u1', jobId: 'j1' },
          { id: 'u2', jobId: 'j2' },
        ]
      },
    },
    apiKey: {
      async findMany() {
        return [
          { id: 'k1', keyPrefix: 'aaaa1111' },
          { id: 'k2', keyPrefix: 'bbbb2222' },
        ]
      },
    },
  })
  assert.equal(cleanReport.safeToAddUsageLedgerJobIdUnique, true)
  assert.equal(cleanReport.safeToAddApiKeyPrefixUnique, true)
  assert.equal(cleanReport.usageLedgerDuplicateJobIds.length, 0)
  assert.equal(cleanReport.apiKeyDuplicatePrefixes.length, 0)

  const dirtyReport = await inspectConstraintDuplicates({
    usageLedger: {
      async findMany() {
        return [
          { id: 'u1', jobId: 'j_dup' },
          { id: 'u2', jobId: 'j_dup' },
          { id: 'u3', jobId: 'j_ok' },
        ]
      },
    },
    apiKey: {
      async findMany() {
        return [
          { id: 'k1', keyPrefix: '12345678' },
          { id: 'k2', keyPrefix: '12345678' },
        ]
      },
    },
  })
  assert.equal(dirtyReport.safeToAddUsageLedgerJobIdUnique, false)
  assert.equal(dirtyReport.safeToAddApiKeyPrefixUnique, false)
  assert.deepEqual(dirtyReport.usageLedgerDuplicateJobIds, [
    { key: 'j_dup', count: 2, rowIds: ['u1', 'u2'] },
  ])
  assert.deepEqual(dirtyReport.apiKeyDuplicatePrefixes, [
    { key: '12345678', count: 2, rowIds: ['k1', 'k2'] },
  ])
  })
})
