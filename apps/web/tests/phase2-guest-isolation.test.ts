import './test-harness'
import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { fakeDb } from './fake-db'
import { setActiveSession } from './mock-next-auth'
import { setCookiesOut, setRequestCookies } from './mock-next-headers'
import { GET as listJobs, POST as createJob } from '@/app/api/jobs/route'
import { GET as getJob } from '@/app/api/jobs/[id]/route'
import { POST as confirmJob } from '@/app/api/jobs/[id]/confirm/route'
import { GET as downloadFile } from '@/app/api/jobs/[id]/file/route'
import { GET as exportJob } from '@/app/api/jobs/[id]/export/route'
import { POST as postJobEvents } from '@/app/api/internal/job-events/route'
import { purgeExpiredExtractions } from '@/backend/ops'
import { hashGuestToken } from '@/backend/quota'
import { resetStorageProviderCache } from '@/backend/storage'
import { resetRateLimitProvider } from '@/backend/rate-limit'

const ENV_SNAPSHOT = { ...process.env }

describe('Phase 2 WS6: Guest Pool isolation & guest ownership integrity', () => {
  let tmpDir: string

  beforeEach(() => {
    fakeDb.reset()
    setActiveSession(null)
    setRequestCookies({})
    resetRateLimitProvider()
    resetStorageProviderCache()
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nunexa-ws6-guest-'))
    process.env.LOCAL_UPLOAD_DIR = tmpDir
    process.env.STORAGE_PROVIDER = 'local'
    process.env.INTERNAL_JOB_EVENT_SECRET = 'internal-ws6-secret'
  })

  afterEach(() => {
    resetStorageProviderCache()
    fs.rmSync(tmpDir, { recursive: true, force: true })
    for (const key of Object.keys(process.env)) {
      if (!(key in ENV_SNAPSHOT)) delete process.env[key]
    }
    Object.assign(process.env, ENV_SNAPSHOT)
  })

  it('creates guest jobs with organizationId=null (no shared Guest Pool org) and guest-scoped storage keys', async () => {
    const form = new FormData()
    form.append(
      'file',
      new File([Buffer.from('%PDF-1.4\n%guest doc')], 'guest-invoice.pdf', {
        type: 'application/pdf',
      }),
    )

    const res = await createJob(
      new NextRequest('http://localhost/api/jobs', {
        method: 'POST',
        body: form,
      }),
    )
    assert.equal(res.status, 202)
    const body = (await res.json()) as { job_id: string }
    const job = (await fakeDb.job.findUnique({ where: { id: body.job_id } })) as {
      id: string
      organizationId: string | null
      userId: string | null
      guestSessionId: string | null
      storageKey: string
    } | null
    assert.ok(job)

    // No shared "Guest Pool" Organization row should be created
    const pool = await fakeDb.organization.findFirst({ where: { name: 'Guest Pool' } })
    assert.equal(pool, null)
    assert.equal(job.organizationId, null)
    assert.equal(job.userId, null)
    assert.ok(job.guestSessionId)
    assert.match(job.storageKey, new RegExp(`^uploads/guest_${job.guestSessionId}/${job.id}/`))

    const guestCookie = setCookiesOut.find((c) => c.name === 'nunexa_guest')?.value
    assert.ok(guestCookie)

    // Guest A can read and download their isolated job
    setRequestCookies({ nunexa_guest: guestCookie! })
    const getRes = await getJob(new NextRequest(`http://localhost/api/jobs/${job.id}`), {
      params: Promise.resolve({ id: job.id }),
    })
    assert.equal(getRes.status, 200)

    const fileRes = await downloadFile(
      new NextRequest(`http://localhost/api/jobs/${job.id}/file`),
      { params: Promise.resolve({ id: job.id }) },
    )
    assert.equal(fileRes.status, 200)

    // Simulate awaiting_selection -> confirm -> completed
    await fakeDb.job.update({
      where: { id: job.id },
      data: {
        status: 'awaiting_selection',
        detectedFieldsJson: JSON.stringify([{ name: 'invoice_no', type: 'string' }]),
      },
    })
    const confirmRes = await confirmJob(
      new NextRequest(`http://localhost/api/jobs/${job.id}/confirm`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ selected_fields: ['invoice_no'] }),
      }),
      { params: Promise.resolve({ id: job.id }) },
    )
    assert.equal(confirmRes.status, 202)

    await fakeDb.job.update({
      where: { id: job.id },
      data: {
        status: 'completed',
        extractedJson: JSON.stringify({ invoice_no: 'INV-GUEST-1' }),
      },
    })

    // internal/job-events succeeds for isolated guest job, sets retentionUntil, and writes 0 UsageLedger rows
    const evRes = await postJobEvents(
      new NextRequest('http://localhost/api/internal/job-events', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-internal-secret': 'internal-ws6-secret',
        },
        body: JSON.stringify({ job_id: job.id, event: 'extraction.completed' }),
      }),
    )
    assert.equal(evRes.status, 200)
    const evBody = await evRes.json()
    assert.equal(evBody.guest, true)

    const afterEvent = await fakeDb.job.findUnique({ where: { id: job.id } })
    assert.ok(afterEvent?.retentionUntil)
    // Phase 3: Guest ledger rows are attributed strictly to guestSessionId with organizationId=null (never a shared org)
    const orgLedgerCount = await fakeDb.usageLedger.count({
      where: { organizationId: { not: null } },
    })
    assert.equal(orgLedgerCount, 0)
    const guestLedgers = await fakeDb.usageLedger.findMany({
      where: { guestSessionId: job.guestSessionId },
    })
    assert.equal(guestLedgers.length, 2) // quota_reserved + quota_consumed
    assert.ok(guestLedgers.every((r) => r.organizationId === null))

    const exportRes = await exportJob(
      new NextRequest(`http://localhost/api/jobs/${job.id}/export?format=json`),
      { params: Promise.resolve({ id: job.id }) },
    )
    assert.equal(exportRes.status, 200)

    // Guest B cannot access Guest A's isolated job
    const guestBToken = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    await fakeDb.guestSession.create({
      data: {
        id: 'guest_b_iso',
        deviceFingerprint: hashGuestToken(guestBToken),
        usedJobs: 0,
      },
    })
    setRequestCookies({ nunexa_guest: guestBToken })
    const bGet = await getJob(new NextRequest(`http://localhost/api/jobs/${job.id}`), {
      params: Promise.resolve({ id: job.id }),
    })
    assert.equal(bGet.status, 404)
  })

  it('blocks org sessions from accessing or listing legacy Guest Pool jobs and skips UsageLedger on legacy guest events', async () => {
    const legacyPool = (await fakeDb.organization.create({
      data: { id: 'org_legacy_pool', name: 'Guest Pool', status: 'active' },
    })) as { id: string }
    await fakeDb.job.create({
      data: {
        id: 'job_legacy_guest',
        organizationId: legacyPool.id,
        userId: null,
        guestSessionId: 'guest_legacy_1',
        channel: 'b2c',
        mode: 'selected_fields',
        fileName: 'legacy-guest.pdf',
        fileSize: 100,
        mimeType: 'application/pdf',
        storageKey: 'uploads/guest_guest_legacy_1/job_legacy_guest/legacy-guest.pdf',
        status: 'completed',
        extractedJson: JSON.stringify({ secret: 'guest-only' }),
      },
    })

    // Even if an authenticated session somehow targeted legacyPool.id, org queries must not expose guest jobs
    setActiveSession({
      user: {
        id: 'u_pool_test',
        organizationId: legacyPool.id,
        role: 'admin',
        email: 'pool@test.com',
      },
    })
    const getRes = await getJob(new NextRequest('http://localhost/api/jobs/job_legacy_guest'), {
      params: Promise.resolve({ id: 'job_legacy_guest' }),
    })
    assert.equal(getRes.status, 404)

    const listRes = await listJobs(new NextRequest('http://localhost/api/jobs'))
    assert.equal(listRes.status, 200)
    const listBody = await listRes.json()
    assert.equal(listBody.jobs.length, 0)

    // Legacy guest job completion via job-events does NOT pollute UsageLedger
    const evRes = await postJobEvents(
      new NextRequest('http://localhost/api/internal/job-events', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-internal-secret': 'internal-ws6-secret',
        },
        body: JSON.stringify({ job_id: 'job_legacy_guest', event: 'extraction.completed' }),
      }),
    )
    assert.equal(evRes.status, 200)
    assert.equal(await fakeDb.usageLedger.count({}), 0)
  })

  it('purges expired isolated guest jobs cleanly without requiring an organizationId', async () => {
    await fakeDb.job.create({
      data: {
        id: 'job_guest_expired',
        organizationId: null,
        userId: null,
        guestSessionId: 'guest_exp_1',
        channel: 'b2c',
        mode: 'selected_fields',
        fileName: 'expired.pdf',
        fileSize: 50,
        mimeType: 'application/pdf',
        storageKey: 'pending',
        status: 'completed',
        extractedJson: JSON.stringify({ total: '123' }),
        retentionUntil: new Date(Date.now() - 60_000),
        completedAt: new Date(Date.now() - 120_000),
      },
    })

    const res = await purgeExpiredExtractions()
    assert.equal(res.purged, 1)
    const updated = await fakeDb.job.findUnique({ where: { id: 'job_guest_expired' } })
    assert.equal(updated?.extractedJson, null)
  })
})
