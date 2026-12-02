import './test-harness'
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
import { resetStorageProviderCache, StorageUnavailableError } from '@/backend/storage'
import { grantCreditLot } from '@/backend/entitlements'
import { reconstructOrgBalanceFromLedger } from '@/backend/ledger'
import { sweepStuckJobs } from '@/backend/ops'
import { ensurePlansSeeded } from '@/backend/plans'
import {
  commitQuotaReservation,
  refundCommittedJob,
  releaseQuotaReservation,
  reserveQuotaForJob,
} from '@/backend/quota'
import { POST as createJob } from '@/app/api/jobs/route'
import { POST as cancelJob } from '@/app/api/jobs/[id]/cancel/route'
import { POST as postJobEvents } from '@/app/api/internal/job-events/route'

const ENV_SNAPSHOT = { ...process.env }

function buildPdfWithPages(pageCount: number): ArrayBuffer {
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
  lines.push('trailer << /Root 1 0 R >>')
  lines.push('%%EOF')
  const buf = Buffer.from(lines.join('\n'), 'latin1')
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

describe('Phase 3 WS1 & WS2: Atomic quota management & job billing lifecycle', () => {
  let tmpDir = ''

  beforeEach(async () => {
    fakeDb.reset()
    setActiveSession(null)
    setRequestCookies({})
    resetRateLimitProvider()
    resetStorageProviderCache()
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nunexa-p3-quota-'))
    process.env.LOCAL_UPLOAD_DIR = tmpDir
    process.env.STORAGE_PROVIDER = 'local'
    process.env.INTERNAL_JOB_EVENT_SECRET = 'p3-internal-secret'
    process.env.RATE_LIMIT_AUTH_UPLOAD_MAX = '200'

    await fakeDb.organization.create({
      data: { id: 'org_q', name: 'Quota Org', status: 'active' },
    })
    await fakeDb.user.create({
      data: { id: 'user_q', email: 'q@example.com', passwordHash: 'h', status: 'active' },
    })
    await fakeDb.organizationMember.create({
      data: { organizationId: 'org_q', userId: 'user_q', role: 'admin' },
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

  it('prevents concurrent overspending: 10 available pages vs two simultaneous 7-page requests', async () => {
    await db.$transaction(async (tx) => {
      await grantCreditLot(tx, {
        organizationId: 'org_q',
        lotType: 'page_pack',
        sourceType: 'admin_grant',
        sourceId: 'seed_10p',
        planCode: 'pack_100',
        paymentId: 'pay_seed_10',
        amountPaidPaise: 49900,
        grantedPages: 10,
      })
    })

    setActiveSession({ user: { id: 'user_q', organizationId: 'org_q', role: 'admin' } })
    const pdf7 = buildPdfWithPages(7)

    const makeReq = (name: string) => {
      const form = new FormData()
      form.append('file', new File([pdf7], name, { type: 'application/pdf' }))
      return createJob(new NextRequest('http://localhost/api/jobs', { method: 'POST', body: form }))
    }

    const [r1, r2] = await Promise.all([makeReq('a.pdf'), makeReq('b.pdf')])
    const statuses = [r1.status, r2.status].sort()
    assert.deepEqual(statuses, [202, 402])

    const failedRes = r1.status === 402 ? r1 : r2
    const failedBody = await failedRes.json()
    assert.equal(failedBody.error.code, 'INSUFFICIENT_QUOTA')
    assert.equal(failedBody.error.checkout, true)

    const lot = await fakeDb.creditLot.findFirst({ where: { organizationId: 'org_q' } })
    assert.ok(lot)
    assert.equal(lot.remainingPages, 3)
    assert.equal(lot.reservedPages, 7)
    assert.equal(lot.consumedPages, 0)

    assert.equal(await fakeDb.job.count({ where: { organizationId: 'org_q' } }), 1)
    assert.equal(await fakeDb.quotaReservation.count({ where: { organizationId: 'org_q' } }), 1)
    assert.equal(
      await fakeDb.usageLedger.count({
        where: { organizationId: 'org_q', eventType: 'quota_reserved' },
      }),
      1,
    )
  })

  it('survives a 20-way concurrent burst (15 available pages vs twenty 3-page requests -> 5 succeed, 15 fail, 0 negative)', async () => {
    // Exhaust free lifetime allowance so rejected paid requests cannot fall through to free jobs.
    await fakeDb.organization.update({
      where: { id: 'org_q' },
      data: { freeJobsUsed: 7, freeJobsReserved: 0 },
    })
    await fakeDb.user.update({
      where: { id: 'user_q' },
      data: { freeJobsUsed: 7 },
    })

    await db.$transaction(async (tx) => {
      await grantCreditLot(tx, {
        organizationId: 'org_q',
        lotType: 'page_pack',
        sourceType: 'admin_grant',
        sourceId: 'seed_15p',
        planCode: 'pack_100',
        paymentId: 'pay_seed_15',
        amountPaidPaise: 49900,
        grantedPages: 15,
      })
    })

    const jobs = await Promise.all(
      Array.from({ length: 20 }, (_, idx) =>
        db.job.create({
          data: {
            id: `burst_job_${idx}`,
            organizationId: 'org_q',
            userId: 'user_q',
            fileName: `doc_${idx}.pdf`,
            fileSize: 512,
            mimeType: 'application/pdf',
            storageKey: `uploads/org_org_q/burst_job_${idx}/doc.pdf`,
            pageCount: 3,
            billablePages: 3,
          },
        }),
      ),
    )

    const outcomes = await Promise.allSettled(
      jobs.map((j) =>
        reserveQuotaForJob({
          jobId: j.id,
          organizationId: 'org_q',
          userId: 'user_q',
          pageCount: 3,
          billablePages: 3,
          fileSize: 512,
        }),
      ),
    )

    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled')
    const rejected = outcomes.filter((o) => o.status === 'rejected')
    assert.equal(fulfilled.length, 5)
    assert.equal(rejected.length, 15)

    const lot = await fakeDb.creditLot.findFirst({ where: { organizationId: 'org_q' } })
    assert.equal(lot?.remainingPages, 0)
    assert.equal(lot?.reservedPages, 15)

    const recon = await reconstructOrgBalanceFromLedger(db, 'org_q')
    assert.equal(recon.reconstructedAvailablePaidPages, 0)
  })

  it('deduplicates repeated requests with Idempotency-Key and duplicate worker completion events', async () => {
    await db.$transaction(async (tx) => {
      await grantCreditLot(tx, {
        organizationId: 'org_q',
        lotType: 'page_pack',
        sourceType: 'admin_grant',
        sourceId: 'seed_50p',
        planCode: 'pack_100',
        paymentId: 'pay_seed_50',
        amountPaidPaise: 49900,
        grantedPages: 50,
      })
    })
    setActiveSession({ user: { id: 'user_q', organizationId: 'org_q', role: 'admin' } })
    const pdf4 = buildPdfWithPages(4)

    const sendWithIdem = async () => {
      const form = new FormData()
      form.append('file', new File([pdf4], 'idem.pdf', { type: 'application/pdf' }))
      return createJob(
        new NextRequest('http://localhost/api/jobs', {
          method: 'POST',
          headers: { 'idempotency-key': 'client-req-key-001' },
          body: form,
        }),
      )
    }

    const first = await sendWithIdem()
    assert.equal(first.status, 202)
    const firstJson = await first.json()

    const second = await sendWithIdem()
    assert.equal(second.status, 202)
    const secondJson = await second.json()
    assert.equal(secondJson.job_id, firstJson.job_id)
    assert.equal(secondJson.idempotent_replay, true)

    let lot = await fakeDb.creditLot.findFirst({ where: { organizationId: 'org_q' } })
    assert.equal(lot?.remainingPages, 46)
    assert.equal(lot?.reservedPages, 4)

    await fakeDb.job.update({
      where: { id: firstJson.job_id },
      data: {
        status: 'completed',
        llmModelUsed: 'gemini-2.5-flash-lite',
        extractedJson: JSON.stringify({ total: 1000 }),
      },
    })

    const sendCompletedEvent = () =>
      postJobEvents(
        new NextRequest('http://localhost/api/internal/job-events', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-internal-secret': 'p3-internal-secret',
          },
          body: JSON.stringify({ job_id: firstJson.job_id, event: 'extraction.completed' }),
        }),
      )

    const [ev1, ev2, ev3] = await Promise.all([
      sendCompletedEvent(),
      sendCompletedEvent(),
      sendCompletedEvent(),
    ])
    assert.equal(ev1.status, 200)
    assert.equal(ev2.status, 200)
    assert.equal(ev3.status, 200)

    lot = await fakeDb.creditLot.findFirst({ where: { organizationId: 'org_q' } })
    assert.equal(lot?.remainingPages, 46)
    assert.equal(lot?.reservedPages, 0)
    assert.equal(lot?.consumedPages, 4)

    const consumedRows = await fakeDb.usageLedger.findMany({
      where: { jobId: firstJson.job_id, eventType: 'quota_consumed' },
    })
    assert.equal(consumedRows.length, 1)
    assert.equal(consumedRows[0].billablePages, 4)
    assert.equal(consumedRows[0].costInrPaise, 32)
  })

  it('releases reservations on terminal failure, cancellation, stuck sweeper, and tx failure; retains on retry; supports refund', async () => {
    await db.$transaction(async (tx) => {
      await grantCreditLot(tx, {
        organizationId: 'org_q',
        lotType: 'page_pack',
        sourceType: 'admin_grant',
        sourceId: 'seed_30p',
        planCode: 'pack_100',
        paymentId: 'pay_seed_30',
        amountPaidPaise: 49900,
        grantedPages: 30,
      })
    })
    setActiveSession({ user: { id: 'user_q', organizationId: 'org_q', role: 'admin' } })
    const pdf5 = buildPdfWithPages(5)

    // 1) Terminal failure releases all 5 pages
    const f1 = new FormData()
    f1.append('file', new File([pdf5], 'fail.pdf', { type: 'application/pdf' }))
    const j1Res = await createJob(
      new NextRequest('http://localhost/api/jobs', { method: 'POST', body: f1 }),
    )
    const j1Id = (await j1Res.json()).job_id

    await fakeDb.job.update({
      where: { id: j1Id },
      data: { status: 'failed', errorCode: 'EXTRACT_FAILED', errorMessage: 'LLM failed' },
    })
    const failEv = await postJobEvents(
      new NextRequest('http://localhost/api/internal/job-events', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-internal-secret': 'p3-internal-secret',
        },
        body: JSON.stringify({ job_id: j1Id, event: 'extraction.failed' }),
      }),
    )
    assert.equal(failEv.status, 200)
    await postJobEvents(
      new NextRequest('http://localhost/api/internal/job-events', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-internal-secret': 'p3-internal-secret',
        },
        body: JSON.stringify({ job_id: j1Id, event: 'extraction.failed' }),
      }),
    )
    let lot = await fakeDb.creditLot.findFirst({ where: { organizationId: 'org_q' } })
    assert.equal(lot?.remainingPages, 30)
    assert.equal(lot?.reservedPages, 0)
    assert.equal(lot?.consumedPages, 0)

    // 2) Retryable worker failure retains reservation (`queued_extract` + `attemptCount: 1`), then retry commits once
    const f2 = new FormData()
    f2.append('file', new File([pdf5], 'retry.pdf', { type: 'application/pdf' }))
    const j2Res = await createJob(
      new NextRequest('http://localhost/api/jobs', { method: 'POST', body: f2 }),
    )
    const j2Id = (await j2Res.json()).job_id

    await fakeDb.job.update({
      where: { id: j2Id },
      data: { status: 'queued_extract', stage: 'retrying', attemptCount: 1 },
    })
    const retryRes = await reserveQuotaForJob({
      jobId: j2Id,
      organizationId: 'org_q',
      userId: 'user_q',
      pageCount: 5,
      billablePages: 5,
      fileSize: pdf5.byteLength,
    })
    assert.equal(retryRes.alreadyReserved, true)
    lot = await fakeDb.creditLot.findFirst({ where: { organizationId: 'org_q' } })
    assert.equal(lot?.remainingPages, 25)
    assert.equal(lot?.reservedPages, 5)

    await fakeDb.job.update({
      where: { id: j2Id },
      data: { status: 'completed', llmModelUsed: 'rules:regex-v1' },
    })
    await commitQuotaReservation({ jobId: j2Id })
    lot = await fakeDb.creditLot.findFirst({ where: { organizationId: 'org_q' } })
    assert.equal(lot?.remainingPages, 25)
    assert.equal(lot?.reservedPages, 0)
    assert.equal(lot?.consumedPages, 5)

    // Refund restores 5 pages via compensating ledger entry without deleting history
    const refundRes = await refundCommittedJob({
      jobId: j2Id,
      reason: 'customer_quality_dispute',
      actorId: 'user_q',
    })
    assert.equal(refundRes.alreadyRefunded, false)
    lot = await fakeDb.creditLot.findFirst({ where: { organizationId: 'org_q' } })
    assert.equal(lot?.remainingPages, 30)
    assert.equal(lot?.consumedPages, 0)
    assert.equal(
      await fakeDb.usageLedger.count({ where: { jobId: j2Id, eventType: 'quota_consumed' } }),
      1,
    )
    assert.equal(
      await fakeDb.usageLedger.count({ where: { jobId: j2Id, eventType: 'quota_refunded' } }),
      1,
    )

    // 3) User cancellation (`POST /api/jobs/[id]/cancel`) releases reservation
    const f3 = new FormData()
    f3.append('file', new File([pdf5], 'cancel.pdf', { type: 'application/pdf' }))
    const j3Id = (
      await (
        await createJob(new NextRequest('http://localhost/api/jobs', { method: 'POST', body: f3 }))
      ).json()
    ).job_id
    lot = await fakeDb.creditLot.findFirst({ where: { organizationId: 'org_q' } })
    assert.equal(lot?.remainingPages, 25)

    const cancelRes = await cancelJob(
      new NextRequest(`http://localhost/api/jobs/${j3Id}/cancel`, { method: 'POST' }),
      { params: Promise.resolve({ id: j3Id }) },
    )
    assert.equal(cancelRes.status, 200)
    lot = await fakeDb.creditLot.findFirst({ where: { organizationId: 'org_q' } })
    assert.equal(lot?.remainingPages, 30)
    assert.equal(lot?.reservedPages, 0)

    // 4) Stuck-job sweeper (`sweepStuckJobs`) releases reservation automatically
    const f4 = new FormData()
    f4.append('file', new File([pdf5], 'stuck.pdf', { type: 'application/pdf' }))
    const j4Id = (
      await (
        await createJob(new NextRequest('http://localhost/api/jobs', { method: 'POST', body: f4 }))
      ).json()
    ).job_id
    await fakeDb.job.update({
      where: { id: j4Id },
      data: { createdAt: new Date(Date.now() - 60 * 60_000) },
    })
    const swept = await sweepStuckJobs(30)
    assert.equal(swept.updated, 1)
    assert.equal(swept.reservations_released, 1)
    lot = await fakeDb.creditLot.findFirst({ where: { organizationId: 'org_q' } })
    assert.equal(lot?.remainingPages, 30)
    assert.equal(lot?.reservedPages, 0)

    // 5) Failed DB transaction rolls back completely without partial credit deduction
    const origLedgerCreate = fakeDb.usageLedger.create
    fakeDb.usageLedger.create = async () => {
      throw new StorageUnavailableError('Simulated mid-tx DB failure')
    }
    try {
      await fakeDb.job.create({
        data: {
          id: 'job_tx_abort',
          organizationId: 'org_q',
          userId: 'user_q',
          fileName: 'tx.pdf',
          fileSize: 100,
          mimeType: 'application/pdf',
          storageKey: 'pending',
        },
      })
      await assert.rejects(() =>
        reserveQuotaForJob({
          jobId: 'job_tx_abort',
          organizationId: 'org_q',
          userId: 'user_q',
          pageCount: 5,
          billablePages: 5,
          fileSize: 100,
        }),
      )
    } finally {
      fakeDb.usageLedger.create = origLedgerCreate
    }

    lot = await fakeDb.creditLot.findFirst({ where: { organizationId: 'org_q' } })
    assert.equal(lot?.remainingPages, 30)
    assert.equal(lot?.reservedPages, 0)
    assert.equal(
      await fakeDb.quotaReservation.findUnique({ where: { jobId: 'job_tx_abort' } }),
      null,
    )

    const recon = await reconstructOrgBalanceFromLedger(db, 'org_q')
    assert.equal(recon.reconstructedAvailablePaidPages, 30)
    await releaseQuotaReservation({ jobId: 'non_existent', reason: 'NOOP' })
  })
})
