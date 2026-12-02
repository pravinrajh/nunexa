import './test-harness'
import http from 'http'
import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { fakeDb } from './fake-db'
import { setActiveSession } from './mock-next-auth'
import {
  enqueueWebhookDeliveries,
  processWebhookDeliveryBatch,
  retryWebhookDelivery,
} from '@/backend/webhook-outbox'
import { PATCH as patchMemory } from '@/app/api/document-memory/[id]/route'
import { GET as listPlatformJobs } from '@/app/api/platform/jobs/route'

const ENV_SNAPSHOT = { ...process.env }

async function seedOrgs() {
  await fakeDb.organization.create({ data: { id: 'org_1', name: 'Org 1', status: 'active' } })
  await fakeDb.organization.create({ data: { id: 'org_2', name: 'Org 2', status: 'active' } })
  await fakeDb.user.create({
    data: { id: 'u_admin', email: 'admin@org1.com', passwordHash: 'x', status: 'active' },
  })
  await fakeDb.user.create({
    data: { id: 'u_plat', email: 'ops@nunexa.test', passwordHash: 'x', status: 'active' },
  })
  await fakeDb.organizationMember.create({
    data: { id: 'om_admin', organizationId: 'org_1', userId: 'u_admin', role: 'admin' },
  })
  await fakeDb.organizationMember.create({
    data: { id: 'om_plat', organizationId: 'org_1', userId: 'u_plat', role: 'member' },
  })
}

describe('R4: Webhook outbox failure / retry / dead', () => {
  let server: http.Server | null = null
  let baseUrl = ''
  let statusSequence: number[] = []

  beforeEach(async () => {
    fakeDb.reset()
    setActiveSession(null)
    Object.assign(process.env, ENV_SNAPSHOT)
    process.env.ALLOW_LOCAL_WEBHOOKS = 'true'
    ;(process.env as Record<string, string | undefined>).NODE_ENV = 'test'
    statusSequence = [500, 500, 500, 500, 500]
    await seedOrgs()

    server = http.createServer((_req, res) => {
      const code = statusSequence.shift() ?? 500
      res.writeHead(code, { 'Content-Type': 'text/plain' })
      res.end(code >= 200 && code < 300 ? 'ok' : 'fail')
    })
    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve())
    })
    const addr = server.address()
    assert.ok(addr && typeof addr === 'object')
    baseUrl = `http://127.0.0.1:${addr.port}/hook`
  })

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()))
      server = null
    }
    for (const key of Object.keys(process.env)) {
      if (!(key in ENV_SNAPSHOT)) delete process.env[key]
    }
    Object.assign(process.env, ENV_SNAPSHOT)
  })

  it('marks deliveries dead after maxAttempts and retryWebhookDelivery recovers', async () => {
    await fakeDb.webhook.create({
      data: {
        id: 'wh_1',
        organizationId: 'org_1',
        url: baseUrl,
        secret: 'whsec_test',
        status: 'active',
        events: 'extraction.completed',
      },
    })
    await fakeDb.platformEvent.create({
      data: {
        id: 'pe_1',
        organizationId: 'org_1',
        eventType: 'extraction.completed',
        payloadJson: JSON.stringify({ job_id: 'job_x' }),
        idempotencyKey: 'idem_r4_1',
      },
    })

    const created = await enqueueWebhookDeliveries({
      organizationId: 'org_1',
      platformEventId: 'pe_1',
      eventType: 'extraction.completed',
      payload: { job_id: 'job_x', event: 'extraction.completed' },
    })
    assert.equal(created, 1)

    const deliveries = await fakeDb.webhookDelivery.findMany({ where: { organizationId: 'org_1' } })
    assert.equal(deliveries.length, 1)
    const deliveryId = String(deliveries[0].id)

    // Force a short budget so five failures land as dead quickly.
    await fakeDb.webhookDelivery.update({
      where: { id: deliveryId },
      data: { maxAttempts: 2, nextAttemptAt: new Date(Date.now() - 1000) },
    })

    const first = await processWebhookDeliveryBatch(10)
    assert.equal(first.attempted, 1)
    assert.equal(first.failed, 1)

    await fakeDb.webhookDelivery.update({
      where: { id: deliveryId },
      data: { nextAttemptAt: new Date(Date.now() - 1000) },
    })
    const second = await processWebhookDeliveryBatch(10)
    assert.equal(second.dead, 1)

    const dead = await fakeDb.webhookDelivery.findUnique({ where: { id: deliveryId } })
    assert.equal(dead?.status, 'dead')

    statusSequence = [200]
    const retried = await retryWebhookDelivery(deliveryId, 'org_1')
    assert.equal(retried, 'delivered')
    const delivered = await fakeDb.webhookDelivery.findUnique({ where: { id: deliveryId } })
    assert.equal(delivered?.status, 'delivered')
  })
})

describe('R5: Document Memory cross-org IDOR + PATCH', () => {
  beforeEach(async () => {
    fakeDb.reset()
    setActiveSession(null)
    await seedOrgs()
    await fakeDb.documentMemory.create({
      data: {
        id: 'mem_org2',
        organizationId: 'org_2',
        fingerprint: 'fp_secret_org2_abcdef',
        docType: 'invoice',
        rulesJson: JSON.stringify([{ field: 'gstin', pattern: 'x' }]),
        successCount: 0,
        failCount: 6,
      },
    })
    await fakeDb.documentMemory.create({
      data: {
        id: 'mem_org1',
        organizationId: 'org_1',
        fingerprint: 'fp_org1_abcdef1234',
        docType: 'invoice',
        rulesJson: JSON.stringify([{ field: 'invoice_number', pattern: 'y' }]),
        successCount: 2,
        failCount: 6,
      },
    })
  })

  it('returns 404 for cross-org memory PATCH and allows own-org unquarantine', async () => {
    setActiveSession({
      user: {
        id: 'u_admin',
        email: 'admin@org1.com',
        organizationId: 'org_1',
        role: 'admin',
      },
    })

    const cross = await patchMemory(
      new NextRequest('http://localhost/api/document-memory/mem_org2', {
        method: 'PATCH',
        body: JSON.stringify({ action: 'unquarantine' }),
        headers: { 'content-type': 'application/json' },
      }),
      { params: Promise.resolve({ id: 'mem_org2' }) },
    )
    assert.equal(cross.status, 404)

    const own = await patchMemory(
      new NextRequest('http://localhost/api/document-memory/mem_org1', {
        method: 'PATCH',
        body: JSON.stringify({ action: 'unquarantine' }),
        headers: { 'content-type': 'application/json' },
      }),
      { params: Promise.resolve({ id: 'mem_org1' }) },
    )
    assert.equal(own.status, 200)
    const body = await own.json()
    assert.equal(body.fail_count, 0)

    const row = await fakeDb.documentMemory.findUnique({ where: { id: 'mem_org1' } })
    assert.equal(row?.failCount, 0)
  })

  it('rejects member role without org.manage_settings', async () => {
    setActiveSession({
      user: {
        id: 'u_plat',
        email: 'ops@nunexa.test',
        organizationId: 'org_1',
        role: 'member',
      },
    })
    const res = await patchMemory(
      new NextRequest('http://localhost/api/document-memory/mem_org1', {
        method: 'PATCH',
        body: JSON.stringify({ action: 'disable' }),
        headers: { 'content-type': 'application/json' },
      }),
      { params: Promise.resolve({ id: 'mem_org1' }) },
    )
    assert.equal(res.status, 403)
  })
})

describe('R6: Platform jobs omit extraction payloads', () => {
  const prevEmails = process.env.PLATFORM_ADMIN_EMAILS

  beforeEach(async () => {
    fakeDb.reset()
    setActiveSession(null)
    process.env.PLATFORM_ADMIN_EMAILS = 'ops@nunexa.test'
    await seedOrgs()
    await fakeDb.job.create({
      data: {
        id: 'job_secret',
        organizationId: 'org_1',
        userId: 'u_admin',
        channel: 'b2b',
        fileName: 'secret-invoice.pdf',
        fileSize: 99,
        mimeType: 'application/pdf',
        storageKey: 'k/secret',
        status: 'completed',
        extractedJson: JSON.stringify({ gstin: '29AAAAA0000A1ZY', total_amount: 99999 }),
        confidenceJson: JSON.stringify({ gstin: 0.99 }),
        validationJson: JSON.stringify({ ok: false, issues: [{ message: 'tax mismatch' }] }),
        billablePages: 2,
        completedAt: new Date(),
      },
    })
  })

  afterEach(() => {
    if (prevEmails === undefined) delete process.env.PLATFORM_ADMIN_EMAILS
    else process.env.PLATFORM_ADMIN_EMAILS = prevEmails
  })

  it('lists metadata only — no file names or extracted fields', async () => {
    setActiveSession({
      user: {
        id: 'u_plat',
        email: 'ops@nunexa.test',
        organizationId: 'org_1',
        role: 'member',
      },
    })

    const res = await listPlatformJobs(new NextRequest('http://localhost/api/platform/jobs'))
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.ok(Array.isArray(body.jobs))
    assert.equal(body.jobs.length, 1)
    const job = body.jobs[0]
    assert.equal(job.id, 'job_secret')
    assert.equal(job.status, 'completed')
    assert.equal('file_name' in job, false)
    assert.equal('fileName' in job, false)
    assert.equal('extracted' in job, false)
    assert.equal('extracted_json' in job, false)
    assert.equal('confidence' in job, false)
    assert.equal('validation' in job, false)
    const raw = JSON.stringify(body)
    assert.ok(!raw.includes('secret-invoice.pdf'))
    assert.ok(!raw.includes('29AAAAA0000A1ZY'))
    assert.ok(!raw.includes('99999'))
    assert.match(body.privacy_note || '', /omitted/i)
  })
})
