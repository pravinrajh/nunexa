#!/usr/bin/env node
/**
 * Idempotent local-to-S3/R2 upload migration CLI for Nunexa.
 *
 * Usage (from repo root):
 *   STORAGE_PROVIDER=r2 STORAGE_BUCKET=... STORAGE_ENDPOINT=... \
 *   STORAGE_ACCESS_KEY_ID=... STORAGE_SECRET_ACCESS_KEY=... \
 *   node scripts/migrate_storage_to_s3.mjs [--dry-run] [--delete-local] [--canonicalize-keys] [--batch=500]
 */

import path from 'node:path'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access, readdir, rmdir, stat, unlink } from 'node:fs/promises'

const require = createRequire(import.meta.url)
const webNodeModules = path.resolve(process.cwd(), 'apps/web/node_modules')
const { PrismaClient } = require(path.join(webNodeModules, '@prisma/client'))
const {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} = require(path.join(webNodeModules, '@aws-sdk/client-s3'))

function parseArgs(argv) {
  const flags = {
    dryRun: false,
    deleteLocal: false,
    canonicalizeKeys: false,
    batch: 500,
  }
  for (const arg of argv) {
    if (arg === '--dry-run') flags.dryRun = true
    else if (arg === '--delete-local') flags.deleteLocal = true
    else if (arg === '--canonicalize-keys') flags.canonicalizeKeys = true
    else if (arg.startsWith('--batch=')) {
      const n = Number(arg.split('=')[1])
      if (Number.isFinite(n) && n > 0) flags.batch = Math.floor(n)
    }
  }
  return flags
}

function normalizeKey(rawKey) {
  const trimmed = String(rawKey || '').trim()
  if (!trimmed || trimmed === 'pending') throw new Error('Storage key is pending/empty')
  if (trimmed.includes('\0') || trimmed.includes('\\') || trimmed.startsWith('/')) {
    throw new Error(`Invalid storage key: ${trimmed}`)
  }
  const segs = trimmed.split('/')
  if (segs.some((s) => !s || s === '.' || s === '..')) {
    throw new Error(`Unsafe storage key segment: ${trimmed}`)
  }
  return segs.join('/')
}

function sanitizeSeg(raw) {
  return String(raw || '').replace(/[^a-zA-Z0-9._-]/g, '_') || 'unknown'
}

function buildCanonicalKey(job) {
  const prefix = (process.env.STORAGE_KEY_PREFIX ?? 'uploads').trim().replace(/^\/+|\/+$/g, '')
  const scope = job.guestSessionId
    ? `guest_${sanitizeSeg(job.guestSessionId)}`
    : job.organizationId
      ? `org_${sanitizeSeg(job.organizationId)}`
      : 'shared'
  const fileBase = path.posix.basename(String(job.fileName || 'document.bin').replace(/\\/g, '/'))
  const safeName = fileBase.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '') || 'document.bin'
  return [prefix, scope, sanitizeSeg(job.id), safeName].filter(Boolean).join('/')
}

async function fileSha256(filePath) {
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of createReadStream(filePath)) {
    bytes += chunk.length
    hash.update(chunk)
  }
  return { sha256: hash.digest('hex'), bytes }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const provider = (process.env.STORAGE_PROVIDER || '').trim().toLowerCase()
  if (provider !== 's3' && provider !== 'r2') {
    console.error('ERROR: Set STORAGE_PROVIDER=r2 or STORAGE_PROVIDER=s3 to migrate local uploads.')
    process.exit(2)
  }

  const bucket = process.env.STORAGE_BUCKET?.trim()
  const endpoint = process.env.STORAGE_ENDPOINT?.trim() || undefined
  const region =
    process.env.STORAGE_REGION?.trim() ||
    process.env.AWS_REGION?.trim() ||
    (provider === 'r2' ? 'auto' : 'us-east-1')
  const accessKeyId =
    process.env.STORAGE_ACCESS_KEY_ID?.trim() || process.env.AWS_ACCESS_KEY_ID?.trim()
  const secretAccessKey =
    process.env.STORAGE_SECRET_ACCESS_KEY?.trim() || process.env.AWS_SECRET_ACCESS_KEY?.trim()

  if (!bucket || !accessKeyId || !secretAccessKey || (provider === 'r2' && !endpoint)) {
    console.error('ERROR: Missing STORAGE_BUCKET / credentials / endpoint.')
    process.exit(2)
  }

  const localRaw = process.env.LOCAL_UPLOAD_DIR || './.tmp/uploads'
  const localRoot = path.isAbsolute(localRaw) ? path.resolve(localRaw) : path.resolve(process.cwd(), localRaw)

  const s3 = new S3Client({
    region,
    endpoint,
    forcePathStyle:
      process.env.STORAGE_FORCE_PATH_STYLE === 'true'
        ? true
        : process.env.STORAGE_FORCE_PATH_STYLE === 'false'
          ? false
          : Boolean(endpoint),
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: { accessKeyId, secretAccessKey },
  })
  const prisma = new PrismaClient()

  const summary = {
    dryRun: args.dryRun,
    scanned: 0,
    migrated: 0,
    skippedAlreadyMigrated: 0,
    skippedMissingLocal: 0,
    deletedLocal: 0,
    failed: [],
  }

  try {
    const jobs = await prisma.job.findMany({
      where: { originalDeletedAt: null },
      orderBy: { createdAt: 'asc' },
      take: args.batch,
      select: {
        id: true,
        organizationId: true,
        guestSessionId: true,
        fileName: true,
        mimeType: true,
        storageKey: true,
      },
    })

    for (const job of jobs) {
      if (!job.storageKey || job.storageKey === 'pending') continue
      summary.scanned += 1
      let sourceKey
      try {
        sourceKey = normalizeKey(job.storageKey)
      } catch (e) {
        summary.failed.push({ jobId: job.id, reason: e.message })
        continue
      }
      const targetKey = args.canonicalizeKeys ? buildCanonicalKey(job) : sourceKey
      let localPath = path.resolve(localRoot, sourceKey)
      let rel = path.relative(localRoot, localPath)
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        summary.failed.push({ jobId: job.id, reason: 'Path traversal blocked' })
        continue
      }

      let hasLocal = false
      try {
        await access(localPath)
        hasLocal = (await stat(localPath)).isFile()
      } catch {
        hasLocal = false
      }

      if (!hasLocal && args.canonicalizeKeys) {
        const safeName =
          path.posix.basename(String(job.fileName || 'document.bin').replace(/\\/g, '/'))
            .replace(/[^a-zA-Z0-9._-]/g, '_')
            .replace(/^\.+/, '') || 'document.bin'
        const legacyPath = path.resolve(localRoot, `${sanitizeSeg(job.id)}/${safeName}`)
        const legacyRel = path.relative(localRoot, legacyPath)
        if (legacyRel && !legacyRel.startsWith('..') && !path.isAbsolute(legacyRel)) {
          try {
            await access(legacyPath)
            if ((await stat(legacyPath)).isFile()) {
              localPath = legacyPath
              hasLocal = true
            }
          } catch {
            /* ignore */
          }
        }
      }

      let existingHead = null
      try {
        existingHead = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: targetKey }))
      } catch {
        existingHead = null
      }

      if (!hasLocal) {
        if (existingHead) {
          if (job.storageKey !== targetKey && !args.dryRun) {
            await prisma.job.update({ where: { id: job.id }, data: { storageKey: targetKey } })
            summary.migrated += 1
          } else {
            summary.skippedAlreadyMigrated += 1
          }
        } else {
          summary.skippedMissingLocal += 1
        }
        continue
      }

      const { sha256, bytes } = await fileSha256(localPath)
      if (args.dryRun) {
        summary.migrated += 1
        continue
      }

      const alreadyMatches =
        existingHead &&
        Number(existingHead.ContentLength ?? -1) === bytes &&
        existingHead.Metadata?.sha256 === sha256

      if (!alreadyMatches) {
        await s3.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: targetKey,
            Body: createReadStream(localPath),
            ContentLength: bytes,
            ContentType: job.mimeType || 'application/octet-stream',
            Metadata: { sha256, job_id: job.id, migrated_from: sourceKey },
          }),
        )
      }

      const verifyHead = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: targetKey }))
      if (Number(verifyHead.ContentLength ?? -1) !== bytes) {
        summary.failed.push({ jobId: job.id, reason: 'Verified size mismatch after upload' })
        continue
      }
      if (verifyHead.Metadata?.sha256 && verifyHead.Metadata.sha256 !== sha256) {
        summary.failed.push({ jobId: job.id, reason: 'Verified SHA-256 mismatch after upload' })
        continue
      }

      if (job.storageKey !== targetKey) {
        await prisma.job.update({ where: { id: job.id }, data: { storageKey: targetKey } })
      }

      if (args.deleteLocal) {
        await unlink(localPath).catch(() => {})
        let cur = path.dirname(localPath)
        while (cur !== localRoot && cur.startsWith(localRoot + path.sep)) {
          const entries = await readdir(cur).catch(() => ['keep'])
          if (entries.length > 0) break
          await rmdir(cur).catch(() => {})
          cur = path.dirname(cur)
        }
        summary.deletedLocal += 1
      }

      if (alreadyMatches && job.storageKey === targetKey) {
        summary.skippedAlreadyMigrated += 1
      } else {
        summary.migrated += 1
      }
    }
  } finally {
    await prisma.$disconnect()
  }

  console.log(JSON.stringify(summary, null, 2))
  if (summary.failed.length > 0) process.exit(1)
}

main().catch((err) => {
  console.error('Migration failed:', err.message)
  process.exit(1)
})
