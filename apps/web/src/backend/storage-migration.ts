import { createHash } from 'crypto'
import { createReadStream } from 'fs'
import {
  LocalStorageProvider,
  buildObjectKey,
  normalizeStorageKey,
  sanitizeFileName,
  type StorageProvider,
} from '@/backend/storage'

export interface MigrationDbLike {
  job: {
    findMany(args: {
      where?: Record<string, unknown>
      orderBy?: unknown
      take?: number
      select?: Record<string, boolean>
    }): Promise<Array<Record<string, unknown>>>
    update(args: { where: { id: string }; data: Record<string, unknown> }): Promise<unknown>
  }
}

export interface MigrationOptions {
  db: MigrationDbLike
  local: LocalStorageProvider
  target: StorageProvider
  dryRun?: boolean
  deleteLocalAfterVerify?: boolean
  canonicalizeKey?: boolean
  batchSize?: number
}

export interface MigrationReport {
  scanned: number
  migrated: number
  skippedAlreadyMigrated: number
  skippedMissingLocal: number
  verifiedIntegrity: number
  deletedLocal: number
  failed: Array<{ jobId: string; storageKey: string; reason: string }>
}

async function computeFileSha256(filePath: string): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of createReadStream(filePath)) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    bytes += buf.length
    hash.update(buf)
  }
  return { sha256: hash.digest('hex'), bytes }
}

async function verifyTargetIntegrity(
  target: StorageProvider,
  key: string,
  expectedBytes: number,
  expectedSha256: string,
): Promise<{ ok: boolean; reason?: string }> {
  const head = await target.headObject(key)
  if (!head) {
    return { ok: false, reason: 'Target object missing after upload' }
  }
  if (head.contentLength !== expectedBytes) {
    return {
      ok: false,
      reason: `Size mismatch (expected ${expectedBytes}, got ${head.contentLength})`,
    }
  }
  if (head.sha256 && head.sha256 !== expectedSha256) {
    return { ok: false, reason: 'SHA-256 metadata mismatch' }
  }

  // If object store did not echo custom sha256 metadata (e.g., stripped by proxy),
  // read back stream and verify exact SHA-256 before mutating DB or deleting local file.
  if (!head.sha256) {
    const { stream } = await target.getObjectStream(key)
    const hash = createHash('sha256')
    let readBytes = 0
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      readBytes += buf.length
      hash.update(buf)
    }
    const actualSha = hash.digest('hex')
    if (readBytes !== expectedBytes || actualSha !== expectedSha256) {
      return { ok: false, reason: 'Stream verification checksum mismatch' }
    }
  }

  return { ok: true }
}

/**
 * Idempotent migration of local upload files into configured S3/R2 target storage.
 * - Verifies uploaded object integrity (size + SHA-256) BEFORE updating Job.storageKey.
 * - Never deletes local files unless deleteLocalAfterVerify=true AND integrity + DB update succeed.
 */
export async function migrateLocalUploadsToCloud(
  opts: MigrationOptions,
): Promise<MigrationReport> {
  if (opts.target.kind === 'local') {
    throw new Error('Target storage provider must be s3 or r2 for migration')
  }

  const report: MigrationReport = {
    scanned: 0,
    migrated: 0,
    skippedAlreadyMigrated: 0,
    skippedMissingLocal: 0,
    verifiedIntegrity: 0,
    deletedLocal: 0,
    failed: [],
  }

  const jobs = (await opts.db.job.findMany({
    where: { originalDeletedAt: null },
    orderBy: { createdAt: 'asc' },
    take: opts.batchSize ?? 1000,
    select: {
      id: true,
      organizationId: true,
      guestSessionId: true,
      fileName: true,
      mimeType: true,
      storageKey: true,
      originalDeletedAt: true,
    },
  })) as Array<{
    id: string
    organizationId: string | null
    guestSessionId: string | null
    fileName: string
    mimeType: string
    storageKey: string
    originalDeletedAt: Date | null
  }>

  for (const job of jobs) {
    if (!job.storageKey || job.storageKey === 'pending') continue
    report.scanned += 1

    let sourceKey: string
    try {
      sourceKey = normalizeStorageKey(job.storageKey)
    } catch (err) {
      report.failed.push({
        jobId: job.id,
        storageKey: job.storageKey,
        reason: err instanceof Error ? err.message : 'Invalid key',
      })
      continue
    }

    const targetKey = opts.canonicalizeKey
      ? buildObjectKey({
          jobId: job.id,
          fileName: job.fileName,
          organizationId: job.organizationId,
          guestSessionId: job.guestSessionId,
        })
      : sourceKey

    // Idempotency check: if targetKey already exists in cloud storage, verify against local if present
    const existingHead = await opts.target.headObject(targetKey)
    let localKeyForCleanup = sourceKey
    let localHead = await opts.local.headObject(sourceKey)
    if (!localHead && opts.canonicalizeKey) {
      const legacyCandidate = normalizeStorageKey(`${job.id}/${sanitizeFileName(job.fileName)}`)
      const legacyHead = await opts.local.headObject(legacyCandidate)
      if (legacyHead) {
        localHead = legacyHead
        localKeyForCleanup = legacyCandidate
      }
    }

    if (existingHead && !localHead && job.storageKey === targetKey) {
      report.skippedAlreadyMigrated += 1
      continue
    }

    if (!localHead) {
      if (existingHead && job.storageKey !== targetKey) {
        // Already uploaded earlier before DB update; update DB reference safely
        if (!opts.dryRun) {
          await opts.db.job.update({
            where: { id: job.id },
            data: { storageKey: targetKey },
          })
        }
        report.migrated += 1
      } else if (existingHead) {
        report.skippedAlreadyMigrated += 1
      } else {
        report.skippedMissingLocal += 1
      }
      continue
    }

    try {
      const localPath = opts.local.resolvePath(localKeyForCleanup)
      const { sha256, bytes } = await computeFileSha256(localPath)

      if (opts.dryRun) {
        report.migrated += 1
        continue
      }

      if (
        !existingHead ||
        existingHead.contentLength !== bytes ||
        (existingHead.sha256 && existingHead.sha256 !== sha256)
      ) {
        await opts.target.putObject({
          key: targetKey,
          body: createReadStream(localPath),
          contentType: job.mimeType || 'application/octet-stream',
          contentLength: bytes,
          sha256,
          metadata: {
            job_id: job.id,
            migrated_from: localKeyForCleanup,
          },
        })
      }

      const verified = await verifyTargetIntegrity(opts.target, targetKey, bytes, sha256)
      if (!verified.ok) {
        report.failed.push({
          jobId: job.id,
          storageKey: localKeyForCleanup,
          reason: verified.reason || 'Integrity verification failed',
        })
        continue
      }
      report.verifiedIntegrity += 1

      if (job.storageKey !== targetKey) {
        await opts.db.job.update({
          where: { id: job.id },
          data: { storageKey: targetKey },
        })
      }

      if (opts.deleteLocalAfterVerify) {
        const deleted = await opts.local.deleteObject(localKeyForCleanup)
        if (deleted) report.deletedLocal += 1
      }

      if (existingHead && job.storageKey === targetKey && existingHead.contentLength === bytes) {
        report.skippedAlreadyMigrated += 1
      } else {
        report.migrated += 1
      }
    } catch (err) {
      report.failed.push({
        jobId: job.id,
        storageKey: localKeyForCleanup,
        reason: err instanceof Error ? err.message : 'Migration error',
      })
    }
  }

  return report
}
