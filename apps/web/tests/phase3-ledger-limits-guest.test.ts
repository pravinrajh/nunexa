import './test-harness'
import { randomUUID } from 'crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { fakeDb } from './fake-db'
import { setActiveSession } from './mock-next-auth'
import { setRequestCookies } from './mock-next-headers'
import { db } from '@/backend/db'
import { resetRateLimitProvider } from '@/backend/rate-limit'
import { resetStorageProviderCache } from '@/backend/storage'
import { activateSubscription, createCheckoutOrder } from '@/backend/billing'
import { createApiKey } from '@/backend/api-keys'
import {
  appendLedgerEntry,
  estimateCostPaise,
  estimateUnitCostPaise,
  reconstructOrgBalanceFromLedger,
} from '@/backend/ledger'
import { ensurePlansSeeded } from '@/backend/plans'
import { commitQuotaReservation, hashGuestToken } from '@/backend/quota'
import { POST as createJob } from '@/app/api/jobs/route'
import { GET as getJob } from '@/app/api/jobs/[id]/route'
import { POST as postB2bExtractions } from '@/app/api/v1/extractions/route'
import { POST as postJobEvents } from '@/app/api/internal/job-events/route'
import { POST as postSignup } from '@/app/api/auth/signup/route'
import { GET as getBillingStatus } from '@/app/api/billing/status/route'

const ENV_SNAPSHOT = { ...process.env }

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

const PNG_1X1 = toArrayBuffer(
  Buffer.from(
    '89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c63f8cfc000000301010018dd8db00000000049454e44ae426082',
    'hex',
  ),
)

function buildPdfBuffer(pageCount: number): Buffer {
  const lines: string[] = ['%PDF-1.4']
  const kids: string[] = []
  for (let i = 0; i < pageCount; i++) {
    kids.push(`${3 + i} 0 R`)
  }
  lines.push('1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj')
  lines.push(`2 0 obj << /Type /Pages /Count ${pageCount} /Kids [ ${kids.join(' ')} ] >> endobj`)
  for (let i = 0; i < pageCount; i++) {
    lines.push(`${3 + i} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj`)
  }
  lines.push('trailer << /Root 1 0 R >>\n%%EOF')
  return Buffer.from(lines.join('\n'), 'latin1')
}

function buildPdfWithPages(pageCount: number): ArrayBuffer {
  return toArrayBuffer(buildPdfBuffer(pageCount))
}

describe('Phase 3 WS5–WS8: Ledger paise/immutability, Plan limits, Guest isolation & Billing Status API', () => {
  let tmpDir = ''

  beforeEach(async () => {
    fakeDb.reset()
    setActiveSession(null)
    setRequestCookies({})
    resetRateLimitProvider()
    resetStorageProviderCache()
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nunexa-p3-llg-'))
    process.env.LOCAL_UPLOAD_DIR = tmpDir
    process.env.STORAGE_PROVIDER = 'local'
    process.env.INTERNAL_JOB_EVENT_SECRET = 'p3-internal-secret'
    process.env.RATE_LIMIT_AUTH_UPLOAD_MAX = '200'
    process.env.RATE_LIMIT_GUEST_UPLOAD_MAX = '50'
    process.env.RATE_LIMIT_API_V1_MAX = '200'
    ;(process.env as Record<string, string | undefined>).NODE_ENV = 'test'

    await fakeDb.organization.create({
      data: { id: 'org_lim', name: 'Limit Org', status: 'active' },
    })
    await fakeDb.user.create({
      data: { id: 'u_lim', email: 'lim@example.com', passwordHash: 'h', status: 'active' },
    })
    await fakeDb.organizationMember.create({
      data: { organizationId: 'org_lim', userId: 'u_lim', role: 'admin' },
    })
    await fakeDb.template.create({
      data: {
        id: 'tmpl_lim',
        organizationId: 'org_lim',
        name: 'Invoice',
        isPublished: true,
        fieldsJson: JSON.stringify([{ name: 'total', type: 'string', required: true }]),
      },
    })
    await ensurePlansSeeded()
  })

  afterEach(() => {
    resetStorageProviderCache()
    fs.rmSync(tmpDir, { recursive: true, force: true })
    for (const k of Object.keys(process.env)) {
      if (!(k in ENV_SNAPSHOT)) delete process.env[k]
    }
    Object.assign(process.env, ENV_SNAPSHOT)
  })

  it('enforces integer paise COGS, unique business idempotency, and strict UsageLedger immutability', async () => {
    assert.equal(estimateUnitCostPaise('rules:gst-v1'), 0)
    assert.equal(estimateUnitCostPaise('heuristic-v1'), 1)
    assert.equal(estimateUnitCostPaise('gemini-2.5-flash-lite'), 8)
    assert.equal(estimateUnitCostPaise('gpt-4.1-mini'), 20)
    assert.equal(estimateUnitCostPaise(undefined), 5)
    assert.equal(estimateCostPaise('gemini-2.5-flash-lite', 7), 56) // 7 * 8 paise = 56 paise (₹0.56)

    const { entry, alreadyRecorded: dup1 } = await db.$transaction((tx) =>
      appendLedgerEntry(tx, {
        idempotencyKey: 'ledger_idem_unique_1',
        eventType: 'entitlement_granted',
        organizationId: 'org_lim',
        pagesDelta: 100,
        amountPaidPaise: 49900,
        fundingSource: 'page_pack',
        planCode: 'pack_100',
      }),
    )
    assert.equal(dup1, false)

    const { alreadyRecorded: dup2 } = await db.$transaction((tx) =>
      appendLedgerEntry(tx, {
        idempotencyKey: 'ledger_idem_unique_1',
        eventType: 'entitlement_granted',
        organizationId: 'org_lim',
        pagesDelta: 100,
        amountPaidPaise: 49900,
      }),
    )
    assert.equal(dup2, true)

    await assert.rejects(
      () =>
        fakeDb.usageLedger.update({
          where: { id: entry.id },
          data: { pagesDelta: 999 },
        }),
      /immutable/i,
    )
    await assert.rejects(
      () => fakeDb.usageLedger.delete({ where: { id: entry.id } }),
      /immutable/i,
    )
  })

  it('enforces maxFileBytes, maxPagesPerJob, explicit capture_source, parse adjustment, and shared B2C/API free cap', async () => {
    setActiveSession({ user: { id: 'u_lim', organizationId: 'org_lim', role: 'admin' } })

    // 1) Free plan maxFileBytes = 10 MB -> 11 MB PDF rejected with 413 MAX_FILE_SIZE_EXCEEDED
    const oversizedBuf = toArrayBuffer(
      Buffer.concat([buildPdfBuffer(1), Buffer.alloc(11 * 1024 * 1024, 0x20)]),
    )
    const fBig = new FormData()
    fBig.append('file', new File([oversizedBuf], 'big.pdf', { type: 'application/pdf' }))
    const rBig = await createJob(
      new NextRequest('http://localhost/api/jobs', { method: 'POST', body: fBig }),
    )
    assert.equal(rBig.status, 413)
    assert.equal((await rBig.json()).error.code, 'MAX_FILE_SIZE_EXCEEDED')

    // 2) Free plan maxPagesPerJob = 10 -> 12-page PDF rejected with 422 MAX_PAGES_PER_JOB_EXCEEDED
    // even if client tries to spoof `page_count=1` in formData!
    const pdf12 = buildPdfWithPages(12)
    const fPages = new FormData()
    fPages.append('file', new File([pdf12], '12pages.pdf', { type: 'application/pdf' }))
    fPages.append('page_count', '1')
    const rPages = await createJob(
      new NextRequest('http://localhost/api/jobs', { method: 'POST', body: fPages }),
    )
    assert.equal(rPages.status, 422)
    assert.equal((await rPages.json()).error.code, 'MAX_PAGES_PER_JOB_EXCEEDED')

    // 3) Explicit capture_source metadata:
    // Desktop upload named "camera_invoice.png" with capture_source="upload" bills 1 page,
    // while "IMG_001.png" with capture_source="camera" bills 2 pages (`ceil(1 * 1.5)`).
    const fUpload = new FormData()
    fUpload.append('file', new File([PNG_1X1], 'camera_invoice.png', { type: 'image/png' }))
    fUpload.append('capture_source', 'upload')
    const rUpload = await createJob(
      new NextRequest('http://localhost/api/jobs', { method: 'POST', body: fUpload }),
    )
    assert.equal(rUpload.status, 202)
    const jUpload = await fakeDb.job.findUnique({ where: { id: (await rUpload.json()).job_id } })
    assert.equal(jUpload?.captureSource, 'upload')
    assert.equal(jUpload?.billablePages, 1)

    const fCam = new FormData()
    fCam.append('file', new File([PNG_1X1], 'IMG_001.png', { type: 'image/png' }))
    fCam.append('capture_source', 'camera')
    const rCam = await createJob(
      new NextRequest('http://localhost/api/jobs', { method: 'POST', body: fCam }),
    )
    assert.equal(rCam.status, 202)
    const jCam = await fakeDb.job.findUnique({ where: { id: (await rCam.json()).job_id } })
    assert.equal(jCam?.captureSource, 'camera')
    assert.equal(jCam?.billablePages, 2)

    // 4) Unified 7-job free lifetime cap across Studio (`/api/jobs`) AND B2B API (`/api/v1/extractions`):
    const { api_key } = await createApiKey('org_lim', 'Lim Key')
    const pdf1 = buildPdfWithPages(1)
    for (let i = 0; i < 5; i++) {
      const af = new FormData()
      af.append('file', new File([pdf1], `api_${i}.pdf`, { type: 'application/pdf' }))
      af.append('template_id', 'tmpl_lim')
      const ar = await postB2bExtractions(
        new NextRequest('http://localhost/api/v1/extractions', {
          method: 'POST',
          headers: { authorization: `Bearer ${api_key}` },
          body: af,
        }),
      )
      assert.equal(ar.status, 202, `api_${i} expected 202, got ${ar.status}: ${JSON.stringify(await ar.clone().json())}`)
    }

    // 8th extraction via API is rejected with 402 INSUFFICIENT_QUOTA
    const af8 = new FormData()
    af8.append('file', new File([pdf1], 'api_8.pdf', { type: 'application/pdf' }))
    af8.append('template_id', 'tmpl_lim')
    const ar8 = await postB2bExtractions(
      new NextRequest('http://localhost/api/v1/extractions', {
        method: 'POST',
        headers: { authorization: `Bearer ${api_key}` },
        body: af8,
      }),
    )
    assert.equal(ar8.status, 402)
    assert.equal((await ar8.json()).error.code, 'INSUFFICIENT_QUOTA')

    // 5) Upgrade org to Starter -> 12-page PDF succeeds + worker `extraction.parsed` adjusts reservation 12 -> 15!
    const ord = await createCheckoutOrder('org_lim', 'starter')
    await activateSubscription({ orderId: ord.order_id, organizationId: 'org_lim' })

    const fStarter = new FormData()
    fStarter.append('file', new File([pdf12], '12pages_ok.pdf', { type: 'application/pdf' }))
    const rStarter = await createJob(
      new NextRequest('http://localhost/api/jobs', { method: 'POST', body: fStarter }),
    )
    assert.equal(rStarter.status, 202)
    const starterJobId = (await rStarter.json()).job_id

    const parseEv = await postJobEvents(
      new NextRequest('http://localhost/api/internal/job-events', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-internal-secret': 'p3-internal-secret',
        },
        body: JSON.stringify({
          job_id: starterJobId,
          event: 'extraction.parsed',
          page_count: 15,
          billable_pages: 15,
        }),
      }),
    )
    assert.equal(parseEv.status, 200)
    const lotAfterParse = await fakeDb.creditLot.findFirst({ where: { organizationId: 'org_lim' } })
    assert.equal(lotAfterParse?.remainingPages, 85)
    assert.equal(lotAfterParse?.reservedPages, 15)

    await fakeDb.job.update({
      where: { id: starterJobId },
      data: { status: 'completed', llmModelUsed: 'gemini-2.5-flash-lite' },
    })
    await commitQuotaReservation({
      jobId: starterJobId,
      billablePages: 15,
      modelUsed: 'gemini-2.5-flash-lite',
    })

    const statusRes = await getBillingStatus(new NextRequest('http://localhost/api/billing/status'))
    assert.equal(statusRes.status, 200)
    const statusJson = await statusRes.json()
    assert.equal(statusJson.quota.pages_remaining, 85)
    assert.equal(statusJson.quota.subscription_pages_remaining, 85)
    assert.equal(statusJson.subscription.plan_code, 'starter')
    assert.equal(statusJson.credit_lots.length, 1)
    assert.equal(statusJson.purchase_history.length, 1)
    assert.ok(statusJson.usage_history.length >= 1)
    assert.equal(statusJson.ledger.billable_pages, 15)
    assert.equal(statusJson.ledger.cost_paise, 120) // 15 * 8 paise

    const recon = await reconstructOrgBalanceFromLedger(db, 'org_lim')
    assert.equal(recon.reconstructedAvailablePaidPages, 85)
  })

  it('isolates Guest A vs Guest B, prevents concurrent guest trial bypass, releases failed guest trial, and converts cleanly on signup', async () => {
    const pdf1 = buildPdfWithPages(1)
    const pdf6 = buildPdfWithPages(6)

    // Guest maxPagesPerJob = 5 -> 6-page PDF rejected before consuming trial!
    const fGuest6 = new FormData()
    fGuest6.append('file', new File([pdf6], '6p.pdf', { type: 'application/pdf' }))
    const rGuest6 = await createJob(
      new NextRequest('http://localhost/api/jobs', { method: 'POST', body: fGuest6 }),
    )
    assert.equal(rGuest6.status, 422)
    assert.equal((await rGuest6.json()).error.code, 'MAX_PAGES_PER_JOB_EXCEEDED')

    // Pre-create Guest A session and send 5 CONCURRENT upload requests with Guest A's UUID cookie:
    const tokenA = randomUUID()
    await fakeDb.guestSession.create({
      data: {
        id: 'gs_race_a',
        deviceFingerprint: hashGuestToken(tokenA),
        usedJobs: 0,
        reservedJobs: 0,
      },
    })
    setRequestCookies({ nunexa_guest: tokenA })

    const raceResponses = await Promise.all(
      Array.from({ length: 5 }, (_, idx) => {
        const f = new FormData()
        f.append('file', new File([pdf1], `g_${idx}.pdf`, { type: 'application/pdf' }))
        return createJob(
          new NextRequest('http://localhost/api/jobs', { method: 'POST', body: f }),
        )
      }),
    )
    const raceCodes = raceResponses.map((r) => r.status).sort()
    assert.deepEqual(raceCodes, [202, 402, 402, 402, 402])

    const wonRes = raceResponses.find((r) => r.status === 202)!
    const guestAJob1 = (await wonRes.json()).job_id

    // Terminal failure on Guest A's trial job releases `reservedJobs -> 0` so Guest A can retry!
    await fakeDb.job.update({
      where: { id: guestAJob1 },
      data: { status: 'failed', errorCode: 'OCR_ERROR' },
    })
    await postJobEvents(
      new NextRequest('http://localhost/api/internal/job-events', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-internal-secret': 'p3-internal-secret',
        },
        body: JSON.stringify({ job_id: guestAJob1, event: 'extraction.failed' }),
      }),
    )
    let gsA = await fakeDb.guestSession.findUnique({ where: { id: 'gs_race_a' } })
    assert.equal(gsA?.reservedJobs, 0)
    assert.equal(gsA?.usedJobs, 0)

    // Guest A retries and succeeds!
    const fRetry = new FormData()
    fRetry.append('file', new File([pdf1], 'g_ok.pdf', { type: 'application/pdf' }))
    const rRetry = await createJob(
      new NextRequest('http://localhost/api/jobs', { method: 'POST', body: fRetry }),
    )
    assert.equal(rRetry.status, 202)
    const guestAJob2 = (await rRetry.json()).job_id

    await fakeDb.job.update({
      where: { id: guestAJob2 },
      data: { status: 'completed', llmModelUsed: 'rules:v1' },
    })
    await commitQuotaReservation({ jobId: guestAJob2, billablePages: 1, modelUsed: 'rules:v1' })

    const guestLedger = await fakeDb.usageLedger.findFirst({
      where: { jobId: guestAJob2, eventType: 'quota_consumed' },
    })
    assert.ok(guestLedger)
    assert.equal(guestLedger.guestSessionId, 'gs_race_a')
    assert.equal(guestLedger.organizationId, null)
    assert.equal(await fakeDb.organization.findFirst({ where: { name: 'Guest Pool' } }), null)

    // Guest B has completely separate quota and CANNOT access Guest A's job!
    const tokenB = randomUUID()
    await fakeDb.guestSession.create({
      data: {
        id: 'gs_b',
        deviceFingerprint: hashGuestToken(tokenB),
        usedJobs: 0,
        reservedJobs: 0,
      },
    })
    setRequestCookies({ nunexa_guest: tokenB })
    const crossRead = await getJob(
      new NextRequest(`http://localhost/api/jobs/${guestAJob2}`),
      { params: Promise.resolve({ id: guestAJob2 }) },
    )
    assert.equal(crossRead.status, 404)

    const fGuestB = new FormData()
    fGuestB.append('file', new File([pdf1], 'gb.pdf', { type: 'application/pdf' }))
    const rGuestB = await createJob(
      new NextRequest('http://localhost/api/jobs', { method: 'POST', body: fGuestB }),
    )
    assert.equal(rGuestB.status, 202)

    // Guest A signs up for an account (`POST /api/auth/signup` with Guest A's cookie):
    setRequestCookies({ nunexa_guest: tokenA })
    const signupRes = await postSignup(
      new NextRequest('http://localhost/api/auth/signup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Converted User',
          email: 'converted@example.com',
          password: 'Password123!',
          workspaceName: 'Converted Org',
        }),
      }),
    )
    assert.equal(signupRes.status, 201)
    const signupJson = await signupRes.json()
    assert.ok(signupJson.user_id)
    assert.ok(signupJson.organization_id)

    gsA = await fakeDb.guestSession.findUnique({ where: { id: 'gs_race_a' } })
    assert.equal(gsA?.convertedToUserId, signupJson.user_id)

    const migratedJob = await fakeDb.job.findUnique({ where: { id: guestAJob2 } })
    assert.equal(migratedJob?.organizationId, signupJson.organization_id)
    assert.equal(migratedJob?.userId, signupJson.user_id)

    const newOrg = await fakeDb.organization.findUnique({
      where: { id: signupJson.organization_id },
    })
    assert.equal(newOrg?.freeJobsUsed, 0)
    assert.equal(
      await fakeDb.usageLedger.count({ where: { jobId: guestAJob2, eventType: 'quota_consumed' } }),
      1,
    )
  })
})
