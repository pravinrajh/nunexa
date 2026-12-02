import './test-harness'
import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { fakeDb } from './fake-db'
import { setActiveSession } from './mock-next-auth'
import { setRequestCookies } from './mock-next-headers'
import {
  InvalidStorageKeyError,
  LocalStorageProvider,
  S3StorageProvider,
  StorageConfigurationError,
  StorageObjectNotFoundError,
  buildObjectKey,
  deleteStorageObjectWithFallback,
  resetStorageProviderCache,
  resolveStorageConfig,
} from '@/backend/storage'
import { migrateLocalUploadsToCloud } from '@/backend/storage-migration'
import { purgeExpiredExtractions } from '@/backend/ops'
import { GET as downloadJobFile } from '@/app/api/jobs/[id]/file/route'
import { GET as downloadV1File } from '@/app/api/v1/extractions/[id]/file/route'
import { POST as createJob } from '@/app/api/jobs/route'
import { createApiKey } from '@/backend/api-keys'
import { hashGuestToken } from '@/backend/quota'

function createInMemoryS3Server() {
  const store = new Map<string, { body: Buffer; contentType: string; metadata: Record<string, string> }>()
  let rejectAllPuts = false

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url || '/', 'http://127.0.0.1')
    const key = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''))

    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
    req.on('end', () => {
      const reqBody = Buffer.concat(chunks)
      if (req.method === 'PUT') {
        if (rejectAllPuts) {
          res.statusCode = 500
          res.end('Simulated S3 failure')
          return
        }
        const metadata: Record<string, string> = {}
        for (const [hk, hv] of Object.entries(req.headers)) {
          if (hk.startsWith('x-amz-meta-') && typeof hv === 'string') {
            metadata[hk.slice('x-amz-meta-'.length)] = hv
          }
        }
        store.set(key, {
          body: reqBody,
          contentType: String(req.headers['content-type'] || 'application/octet-stream'),
          metadata,
        })
        res.statusCode = 200
        res.setHeader('ETag', '"mock-etag"')
        res.end()
        return
      }

      if (req.method === 'HEAD') {
        const hit = store.get(key)
        if (!hit) {
          res.statusCode = 404
          res.end()
          return
        }
        res.statusCode = 200
        res.setHeader('Content-Length', String(hit.body.length))
        res.setHeader('Content-Type', hit.contentType)
        res.setHeader('ETag', '"mock-etag"')
        for (const [mk, mv] of Object.entries(hit.metadata)) {
          res.setHeader(`x-amz-meta-${mk}`, mv)
        }
        res.end()
        return
      }

      if (req.method === 'GET') {
        const hit = store.get(key)
        if (!hit) {
          res.statusCode = 404
          res.setHeader('Content-Type', 'application/xml')
          res.end('<Error><Code>NoSuchKey</Code></Error>')
          return
        }
        res.statusCode = 200
        res.setHeader('Content-Length', String(hit.body.length))
        res.setHeader('Content-Type', hit.contentType)
        res.setHeader('ETag', '"mock-etag"')
        for (const [mk, mv] of Object.entries(hit.metadata)) {
          res.setHeader(`x-amz-meta-${mk}`, mv)
        }
        res.end(hit.body)
        return
      }

      if (req.method === 'DELETE') {
        store.delete(key)
        res.statusCode = 204
        res.end()
        return
      }

      res.statusCode = 405
      res.end()
    })
  })

  return {
    store,
    setRejectPuts: (v: boolean) => {
      rejectAllPuts = v
    },
    listen: () =>
      new Promise<string>((resolve) => {
        server.listen(0, '127.0.0.1', () => {
          const addr = server.address() as { port: number }
          resolve(`http://127.0.0.1:${addr.port}`)
        })
      }),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

describe('Phase 2 WS1: Shared cloud file storage, ownership, legacy compat & migration', () => {
  let tmpDir: string
  let savedEnv: NodeJS.ProcessEnv

  beforeEach(async () => {
    savedEnv = { ...process.env }
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'nunexa-ws1-'))
    process.env.LOCAL_UPLOAD_DIR = tmpDir
    process.env.STORAGE_PROVIDER = 'local'
    resetStorageProviderCache()
    fakeDb.reset()
    setActiveSession(null)
    setRequestCookies({})
  })

  afterEach(async () => {
    process.env = savedEnv
    resetStorageProviderCache()
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('local provider supports upload, download stream, head, delete, and rejects path traversal', async () => {
    const local = new LocalStorageProvider(tmpDir)
    const key = buildObjectKey({ jobId: 'job_1', fileName: '../../evil name.pdf', organizationId: 'org_1' })
    assert.ok(!key.includes('..'))

    const sample = Buffer.from('%PDF-1.4\nhello local\n%%EOF\n')
    const meta = await local.putObject({ key, body: sample, contentType: 'application/pdf' })
    assert.equal(meta.contentLength, sample.length)
    assert.equal(await local.exists(key), true)

    const downloaded = await local.getObjectBuffer(key)
    assert.deepEqual(downloaded, sample)

    assert.equal(await local.deleteObject(key), true)
    assert.equal(await local.exists(key), false)
    await assert.rejects(() => local.getObjectBuffer(key), StorageObjectNotFoundError)
    await assert.rejects(() => local.getObjectBuffer('../etc/passwd'), InvalidStorageKeyError)
    await assert.rejects(() => local.headObject('pending'), InvalidStorageKeyError)
  })

  it('rejects local storage in production unless explicitly opted in', () => {
    process.env = { ...savedEnv, NODE_ENV: 'production', STORAGE_PROVIDER: 'local' }
    delete process.env.ALLOW_LOCAL_STORAGE_IN_PROD
    assert.throws(() => resolveStorageConfig(), StorageConfigurationError)

    process.env.STORAGE_PROVIDER = 'r2'
    process.env.STORAGE_BUCKET = 'nunexa-docs'
    process.env.STORAGE_ACCESS_KEY_ID = 'key'
    process.env.STORAGE_SECRET_ACCESS_KEY = 'secret'
    delete process.env.STORAGE_ENDPOINT
    assert.throws(() => resolveStorageConfig(), StorageConfigurationError)
  })

  it('S3-compatible provider uploads, streams, signs short-lived URLs, deletes, and handles missing objects', async () => {
    const s3Mock = createInMemoryS3Server()
    const endpoint = await s3Mock.listen()
    try {
      const s3 = new S3StorageProvider({
        kind: 'r2',
        bucket: 'nunexa-bucket',
        region: 'auto',
        endpoint,
        accessKeyId: 'AKIAEXAMPLE',
        secretAccessKey: 'SECRETEXAMPLE',
        forcePathStyle: true,
        signedUrlDefaultSeconds: 120,
      })

      const key = 'uploads/org_a/job_s3_1/invoice.pdf'
      const body = Buffer.from('%PDF-1.4\n%s3 payload\n%%EOF\n')
      await s3.putObject({ key, body, contentType: 'application/pdf', contentLength: body.length })

      const head = await s3.headObject(key)
      assert.equal(head?.contentLength, body.length)

      const signed = await s3.getSignedDownloadUrl(key, { expiresInSeconds: 9999, downloadFileName: 'inv"\r\n.pdf' })
      assert.equal(signed.expiresInSeconds, 300) // clamped <= 300s
      const fetched = await fetch(signed.url)
      assert.equal(fetched.status, 200)
      assert.deepEqual(Buffer.from(await fetched.arrayBuffer()), body)

      assert.equal(await s3.deleteObject(key), true)
      assert.equal(await s3.headObject(key), null)
      await assert.rejects(() => s3.getObjectStream(key), StorageObjectNotFoundError)
    } finally {
      await s3Mock.close()
    }
  })

  it('enforces ownership on /api/jobs/[id]/file & /api/v1/extractions/[id]/file, returns signed URLs, 410 on deleted, and legacy local fallback', async () => {
    const s3Mock = createInMemoryS3Server()
    const endpoint = await s3Mock.listen()
    try {
      process.env.STORAGE_PROVIDER = 'r2'
      process.env.STORAGE_BUCKET = 'nunexa-bucket'
      process.env.STORAGE_ENDPOINT = endpoint
      process.env.STORAGE_ACCESS_KEY_ID = 'AKIAEXAMPLE'
      process.env.STORAGE_SECRET_ACCESS_KEY = 'SECRETEXAMPLE'
      resetStorageProviderCache()

      await fakeDb.organization.create({ data: { id: 'org_a', name: 'Org A', status: 'active' } })
      await fakeDb.organization.create({ data: { id: 'org_b', name: 'Org B', status: 'active' } })
      const guestToken = '33333333-3333-4333-8333-333333333333'
      await fakeDb.guestSession.create({
        data: { id: 'guest_1', deviceFingerprint: hashGuestToken(guestToken), usedJobs: 1 },
      })

      // 1) Cloud object for Org A
      const s3 = new S3StorageProvider({
        kind: 'r2',
        bucket: 'nunexa-bucket',
        region: 'auto',
        endpoint,
        accessKeyId: 'AKIAEXAMPLE',
        secretAccessKey: 'SECRETEXAMPLE',
        forcePathStyle: true,
        signedUrlDefaultSeconds: 120,
      })
      const cloudBytes = Buffer.from('%PDF-1.4\ncloud\n%%EOF\n')
      await s3.putObject({
        key: 'uploads/org_org_a/job_cloud/doc.pdf',
        body: cloudBytes,
        contentType: 'application/pdf',
        contentLength: cloudBytes.length,
      })
      await fakeDb.job.create({
        data: {
          id: 'job_cloud',
          organizationId: 'org_a',
          userId: 'user_a',
          fileName: 'doc.pdf',
          fileSize: cloudBytes.length,
          mimeType: 'application/pdf',
          storageKey: 'uploads/org_org_a/job_cloud/doc.pdf',
          status: 'awaiting_selection',
        },
      })

      // 2) Legacy local object (unmigrated) for Guest 1
      const local = new LocalStorageProvider(tmpDir)
      const legacyBytes = Buffer.from('%PDF-1.4\nlegacy\n%%EOF\n')
      await local.putObject({
        key: 'job_legacy/guest.pdf',
        body: legacyBytes,
        contentType: 'application/pdf',
      })
      await fakeDb.job.create({
        data: {
          id: 'job_legacy',
          organizationId: 'org_b',
          userId: null,
          guestSessionId: 'guest_1',
          fileName: 'guest.pdf',
          fileSize: legacyBytes.length,
          mimeType: 'application/pdf',
          storageKey: 'job_legacy/guest.pdf',
          status: 'awaiting_selection',
        },
      })

      // 3) Deleted original job
      await fakeDb.job.create({
        data: {
          id: 'job_deleted',
          organizationId: 'org_a',
          userId: 'user_a',
          fileName: 'gone.pdf',
          fileSize: 10,
          mimeType: 'application/pdf',
          storageKey: 'uploads/org_org_a/job_deleted/gone.pdf',
          status: 'completed',
          originalDeletedAt: new Date(),
        },
      })

      // Unauth -> 401
      const unauth = await downloadJobFile(
        new NextRequest('http://localhost/api/jobs/job_cloud/file'),
        { params: Promise.resolve({ id: 'job_cloud' }) },
      )
      assert.equal(unauth.status, 401)

      // Org B blocked from Org A cloud file -> 404
      setActiveSession({ user: { id: 'user_b', organizationId: 'org_b', role: 'admin' } })
      const cross = await downloadJobFile(
        new NextRequest('http://localhost/api/jobs/job_cloud/file'),
        { params: Promise.resolve({ id: 'job_cloud' }) },
      )
      assert.equal(cross.status, 404)

      // Org A gets presigned URL and private stream
      setActiveSession({ user: { id: 'user_a', organizationId: 'org_a', role: 'member' } })
      const urlResp = await downloadJobFile(
        new NextRequest('http://localhost/api/jobs/job_cloud/file?mode=url'),
        { params: Promise.resolve({ id: 'job_cloud' }) },
      )
      assert.equal(urlResp.status, 200)
      const urlJson = await urlResp.json()
      assert.ok(urlJson.url.includes('X-Amz-Signature='))
      assert.equal(urlJson.expires_in_seconds, 120)

      // Deleted original -> 410 GONE
      const goneResp = await downloadJobFile(
        new NextRequest('http://localhost/api/jobs/job_deleted/file'),
        { params: Promise.resolve({ id: 'job_deleted' }) },
      )
      assert.equal(goneResp.status, 410)

      // Guest downloads legacy unmigrated local file via S3 fallback
      setActiveSession(null)
      setRequestCookies({ nunexa_guest: guestToken })
      const legacyResp = await downloadJobFile(
        new NextRequest('http://localhost/api/jobs/job_legacy/file'),
        { params: Promise.resolve({ id: 'job_legacy' }) },
      )
      assert.equal(legacyResp.status, 200)
      assert.equal(legacyResp.headers.get('cache-control'), 'private, no-store')
      assert.deepEqual(Buffer.from(await legacyResp.arrayBuffer()), legacyBytes)

      // V1 API key file download for Org A
      const apiKey = await createApiKey('org_a', 'download-test', ['extract:read'])
      const v1Resp = await downloadV1File(
        new NextRequest('http://localhost/api/v1/extractions/job_cloud/file', {
          headers: { authorization: `Bearer ${apiKey.api_key}` },
        }),
        { params: Promise.resolve({ id: 'job_cloud' }) },
      )
      assert.equal(v1Resp.status, 200)
      assert.deepEqual(Buffer.from(await v1Resp.arrayBuffer()), cloudBytes)
    } finally {
      await s3Mock.close()
    }
  })

  it('handles S3 upload failure cleanly without bumping quota or leaving queued pending jobs', async () => {
    const s3Mock = createInMemoryS3Server()
    const endpoint = await s3Mock.listen()
    try {
      s3Mock.setRejectPuts(true)
      process.env.STORAGE_PROVIDER = 'r2'
      process.env.STORAGE_BUCKET = 'nunexa-bucket'
      process.env.STORAGE_ENDPOINT = endpoint
      process.env.STORAGE_ACCESS_KEY_ID = 'AKIAEXAMPLE'
      process.env.STORAGE_SECRET_ACCESS_KEY = 'SECRETEXAMPLE'
      resetStorageProviderCache()

      await fakeDb.organization.create({ data: { id: 'org_u', name: 'Upload Org', status: 'active' } })
      await fakeDb.user.create({
        data: { id: 'user_u', email: 'u@example.com', passwordHash: 'x', freeJobsUsed: 0 },
      })
      setActiveSession({ user: { id: 'user_u', organizationId: 'org_u', role: 'admin' } })

      const form = new FormData()
      form.append(
        'file',
        new Blob(['%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n'], { type: 'application/pdf' }),
        'fail.pdf',
      )

      const res = await createJob(
        new NextRequest('http://localhost/api/jobs', { method: 'POST', body: form }),
      )
      assert.equal(res.status, 503)
      const user = await fakeDb.user.findUnique({ where: { id: 'user_u' } })
      assert.equal(user?.freeJobsUsed, 0)
      const jobs = await fakeDb.job.findMany({ where: { organizationId: 'org_u' } })
      assert.equal(jobs[0]?.status, 'failed')
      assert.equal(jobs[0]?.errorCode, 'STORAGE_UPLOAD_FAILED')
    } finally {
      await s3Mock.close()
    }
  })

  it('migrates local uploads idempotently with integrity verification and preserves files on failure', async () => {
    const s3Mock = createInMemoryS3Server()
    const endpoint = await s3Mock.listen()
    try {
      const local = new LocalStorageProvider(tmpDir)
      const s3 = new S3StorageProvider({
        kind: 'r2',
        bucket: 'nunexa-bucket',
        region: 'auto',
        endpoint,
        accessKeyId: 'AKIAEXAMPLE',
        secretAccessKey: 'SECRETEXAMPLE',
        forcePathStyle: true,
        signedUrlDefaultSeconds: 120,
      })

      const pdfBytes = Buffer.from('%PDF-1.4\nmigration test payload\n%%EOF\n')
      await local.putObject({ key: 'job_m1/doc1.pdf', body: pdfBytes, contentType: 'application/pdf' })
      await fakeDb.job.create({
        data: {
          id: 'job_m1',
          organizationId: 'org_m',
          fileName: 'doc1.pdf',
          fileSize: pdfBytes.length,
          mimeType: 'application/pdf',
          storageKey: 'job_m1/doc1.pdf',
          status: 'awaiting_selection',
          originalDeletedAt: null,
        },
      })

      // 1) Dry run leaves DB and S3 empty
      const dry = await migrateLocalUploadsToCloud({
        db: fakeDb,
        local,
        target: s3,
        dryRun: true,
        canonicalizeKey: true,
      })
      assert.equal(dry.migrated, 1)
      assert.equal(s3Mock.store.size, 0)

      // 2) Failed upload keeps local file intact and keeps old DB reference
      s3Mock.setRejectPuts(true)
      const failRep = await migrateLocalUploadsToCloud({
        db: fakeDb,
        local,
        target: s3,
        deleteLocalAfterVerify: true,
        canonicalizeKey: true,
      })
      s3Mock.setRejectPuts(false)
      assert.equal(failRep.failed.length, 1)
      assert.equal(await local.exists('job_m1/doc1.pdf'), true)
      const jobAfterFail = await fakeDb.job.findUnique({ where: { id: 'job_m1' } })
      assert.equal(jobAfterFail?.storageKey, 'job_m1/doc1.pdf')

      // 3) Real migration verifies SHA-256 + size, updates DB key, keeps local unless deleteLocalAfterVerify
      const okRep = await migrateLocalUploadsToCloud({
        db: fakeDb,
        local,
        target: s3,
        deleteLocalAfterVerify: false,
        canonicalizeKey: true,
      })
      assert.equal(okRep.migrated, 1)
      assert.equal(okRep.verifiedIntegrity, 1)
      assert.equal(okRep.deletedLocal, 0)
      const jobAfterOk = await fakeDb.job.findUnique({ where: { id: 'job_m1' } })
      assert.equal(jobAfterOk?.storageKey, 'uploads/org_org_m/job_m1/doc1.pdf')
      assert.equal(await s3.exists(String(jobAfterOk?.storageKey)), true)

      // 4) Idempotent re-run with deleteLocalAfterVerify cleans up local safely after verification
      const rerun = await migrateLocalUploadsToCloud({
        db: fakeDb,
        local,
        target: s3,
        deleteLocalAfterVerify: true,
        canonicalizeKey: true,
      })
      assert.equal(rerun.skippedAlreadyMigrated, 1)
      assert.equal(rerun.deletedLocal, 1)
      await assert.rejects(() => stat(path.join(tmpDir, 'job_m1/doc1.pdf')))

      // 5) Retention purge removes lingering cloud original when retentionUntil <= now
      await fakeDb.job.create({
        data: {
          id: 'job_ret',
          organizationId: 'org_m',
          fileName: 'ret.pdf',
          fileSize: pdfBytes.length,
          mimeType: 'application/pdf',
          storageKey: 'uploads/org_org_m/job_ret/ret.pdf',
          status: 'awaiting_selection',
          extractedJson: null,
          retentionUntil: new Date(Date.now() - 1000),
          originalDeletedAt: null,
        },
      })
      await s3.putObject({
        key: 'uploads/org_org_m/job_ret/ret.pdf',
        body: pdfBytes,
        contentType: 'application/pdf',
        contentLength: pdfBytes.length,
      })
      process.env.STORAGE_PROVIDER = 'r2'
      process.env.STORAGE_BUCKET = 'nunexa-bucket'
      process.env.STORAGE_ENDPOINT = endpoint
      process.env.STORAGE_ACCESS_KEY_ID = 'AKIAEXAMPLE'
      process.env.STORAGE_SECRET_ACCESS_KEY = 'SECRETEXAMPLE'
      resetStorageProviderCache()

      const purged = await purgeExpiredExtractions()
      assert.equal(purged.originals_deleted, 1)
      assert.equal(await s3.exists('uploads/org_org_m/job_ret/ret.pdf'), false)
      await deleteStorageObjectWithFallback('uploads/org_org_m/job_ret/ret.pdf')
      assert.equal(await s3.exists('uploads/org_org_m/job_ret/ret.pdf'), false)
    } finally {
      await s3Mock.close()
    }
  })
})
