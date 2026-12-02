import './test-harness'
import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { fakeDb } from './fake-db'
import { setActiveSession } from './mock-next-auth'
import { setRequestCookies, setCookiesOut } from './mock-next-headers'
import { hashGuestToken } from '@/backend/quota'
import { GET as getJob } from '@/app/api/jobs/[id]/route'
import { POST as confirmJob } from '@/app/api/jobs/[id]/confirm/route'
import { GET as exportJob } from '@/app/api/jobs/[id]/export/route'
import { POST as createJob } from '@/app/api/jobs/route'

const GUEST_TOKEN_A = '11111111-1111-4111-8111-111111111111'
const GUEST_TOKEN_B = '22222222-2222-4222-8222-222222222222'

describe('Step 1: Cross-tenant IDOR & guest ownership isolation', () => {
  beforeEach(async () => {
    fakeDb.reset()
    setActiveSession(null)
    setRequestCookies({})

    await fakeDb.organization.create({ data: { id: 'org_a', name: 'Org A', status: 'active' } })
    await fakeDb.organization.create({ data: { id: 'org_b', name: 'Org B', status: 'active' } })
    await fakeDb.organization.create({ data: { id: 'org_guest_pool', name: 'Guest Pool', status: 'active' } })

    await fakeDb.guestSession.create({
      data: {
        id: 'guest_a',
        deviceFingerprint: hashGuestToken(GUEST_TOKEN_A),
        usedJobs: 1,
      },
    })
    await fakeDb.guestSession.create({
      data: {
        id: 'guest_b',
        deviceFingerprint: hashGuestToken(GUEST_TOKEN_B),
        usedJobs: 1,
      },
    })

    await fakeDb.template.create({
      data: {
        id: 'tmpl_org_b',
        organizationId: 'org_b',
        name: 'Org B Secret Schema',
        documentType: 'invoice',
        fieldsJson: JSON.stringify([{ name: 'secret_field', type: 'string', required: true }]),
        isPublished: true,
        version: 1,
      },
    })

    await fakeDb.job.create({
      data: {
        id: 'job_org_a',
        organizationId: 'org_a',
        userId: 'user_a',
        guestSessionId: null,
        channel: 'b2c',
        mode: 'selected_fields',
        fileName: 'org-a-invoice.pdf',
        fileSize: 123,
        mimeType: 'application/pdf',
        storageKey: 'job_org_a/org-a-invoice.pdf',
        status: 'awaiting_selection',
        stage: 'awaiting_selection',
        detectedFieldsJson: JSON.stringify([{ name: 'total', type: 'string' }]),
        extractedJson: JSON.stringify({ total: '1000', _confidence: { total: 0.99 } }),
      },
    })

    await fakeDb.job.create({
      data: {
        id: 'job_org_b',
        organizationId: 'org_b',
        userId: 'user_b',
        guestSessionId: null,
        channel: 'b2c',
        mode: 'selected_fields',
        fileName: 'org-b-salary.pdf',
        fileSize: 222,
        mimeType: 'application/pdf',
        storageKey: 'job_org_b/org-b-salary.pdf',
        status: 'awaiting_selection',
        stage: 'awaiting_selection',
        detectedFieldsJson: JSON.stringify([{ name: 'salary', type: 'string' }]),
        extractedJson: JSON.stringify({ salary: '999999' }),
      },
    })

    await fakeDb.job.create({
      data: {
        id: 'job_guest_a',
        organizationId: 'org_guest_pool',
        userId: null,
        guestSessionId: 'guest_a',
        channel: 'b2c',
        mode: 'selected_fields',
        fileName: 'guest-a-doc.pdf',
        fileSize: 100,
        mimeType: 'application/pdf',
        storageKey: 'job_guest_a/guest-a-doc.pdf',
        status: 'awaiting_selection',
        stage: 'awaiting_selection',
        detectedFieldsJson: JSON.stringify([{ name: 'invoice_no', type: 'string' }]),
        extractedJson: JSON.stringify({ invoice_no: 'G-001' }),
      },
    })
  })

  it('rejects unauthenticated callers without guest cookie (401) on GET, confirm, and export', async () => {
    const r1 = await getJob(new NextRequest('http://localhost/api/jobs/job_org_a'), {
      params: Promise.resolve({ id: 'job_org_a' }),
    })
    assert.equal(r1.status, 401)

    const r2 = await confirmJob(
      new NextRequest('http://localhost/api/jobs/job_org_a/confirm', {
        method: 'POST',
        body: JSON.stringify({ selected_fields: ['total'] }),
      }),
      { params: Promise.resolve({ id: 'job_org_a' }) },
    )
    assert.equal(r2.status, 401)

    const r3 = await exportJob(new NextRequest('http://localhost/api/jobs/job_org_a/export?format=json'), {
      params: Promise.resolve({ id: 'job_org_a' }),
    })
    assert.equal(r3.status, 401)
  })

  it('rejects forged or non-UUID guest cookies (401)', async () => {
    setRequestCookies({ nunexa_guest: 'forged-token-123' })
    const r1 = await getJob(new NextRequest('http://localhost/api/jobs/job_guest_a'), {
      params: Promise.resolve({ id: 'job_guest_a' }),
    })
    assert.equal(r1.status, 401)

    setRequestCookies({ nunexa_guest: '99999999-9999-4999-8999-999999999999' })
    const r2 = await getJob(new NextRequest('http://localhost/api/jobs/job_guest_a'), {
      params: Promise.resolve({ id: 'job_guest_a' }),
    })
    assert.equal(r2.status, 401)
  })

  it('blocks Org A from accessing Org B or Guest jobs (404 across GET, confirm, export)', async () => {
    setActiveSession({
      user: { id: 'user_a', organizationId: 'org_a', role: 'admin' },
    })

    for (const targetId of ['job_org_b', 'job_guest_a']) {
      const g = await getJob(new NextRequest(`http://localhost/api/jobs/${targetId}`), {
        params: Promise.resolve({ id: targetId }),
      })
      assert.equal(g.status, 404)

      const c = await confirmJob(
        new NextRequest(`http://localhost/api/jobs/${targetId}/confirm`, {
          method: 'POST',
          body: JSON.stringify({ selected_fields: ['salary'] }),
        }),
        { params: Promise.resolve({ id: targetId }) },
      )
      assert.equal(c.status, 404)

      const e = await exportJob(
        new NextRequest(`http://localhost/api/jobs/${targetId}/export?format=json`),
        { params: Promise.resolve({ id: targetId }) },
      )
      assert.equal(e.status, 404)
    }
  })

  it('blocks Org A from attaching Org B template_id during confirm (404)', async () => {
    setActiveSession({
      user: { id: 'user_a', organizationId: 'org_a', role: 'admin' },
    })
    const res = await confirmJob(
      new NextRequest('http://localhost/api/jobs/job_org_a/confirm', {
        method: 'POST',
        body: JSON.stringify({ selected_fields: ['total'], template_id: 'tmpl_org_b' }),
      }),
      { params: Promise.resolve({ id: 'job_org_a' }) },
    )
    assert.equal(res.status, 404)
  })

  it('allows Org A to read, export, and confirm its own job', async () => {
    setActiveSession({
      user: { id: 'user_a', organizationId: 'org_a', role: 'member' },
    })
    const g = await getJob(new NextRequest('http://localhost/api/jobs/job_org_a'), {
      params: Promise.resolve({ id: 'job_org_a' }),
    })
    assert.equal(g.status, 200)
    const gJson = await g.json()
    assert.equal(gJson.file_name, 'org-a-invoice.pdf')

    const e = await exportJob(new NextRequest('http://localhost/api/jobs/job_org_a/export?format=json'), {
      params: Promise.resolve({ id: 'job_org_a' }),
    })
    assert.equal(e.status, 200)
    const exported = JSON.parse(await e.text())
    assert.equal(exported.total, '1000')

    const c = await confirmJob(
      new NextRequest('http://localhost/api/jobs/job_org_a/confirm', {
        method: 'POST',
        body: JSON.stringify({ selected_fields: ['total'] }),
      }),
      { params: Promise.resolve({ id: 'job_org_a' }) },
    )
    assert.equal(c.status, 202)
  })

  it('allows Guest A to access Guest A job, while blocking Guest B and Org jobs', async () => {
    // Guest B cannot read/confirm/export Guest A's job or Org A's job
    setRequestCookies({ nunexa_guest: GUEST_TOKEN_B })
    for (const targetId of ['job_guest_a', 'job_org_a']) {
      const g = await getJob(new NextRequest(`http://localhost/api/jobs/${targetId}`), {
        params: Promise.resolve({ id: targetId }),
      })
      assert.equal(g.status, 404)

      const c = await confirmJob(
        new NextRequest(`http://localhost/api/jobs/${targetId}/confirm`, {
          method: 'POST',
          body: JSON.stringify({ selected_fields: ['invoice_no'] }),
        }),
        { params: Promise.resolve({ id: targetId }) },
      )
      assert.equal(c.status, 404)

      const e = await exportJob(
        new NextRequest(`http://localhost/api/jobs/${targetId}/export?format=json`),
        { params: Promise.resolve({ id: targetId }) },
      )
      assert.equal(e.status, 404)
    }

    // Guest A succeeds on Guest A's job and cannot attach org template_id
    setRequestCookies({ nunexa_guest: GUEST_TOKEN_A })
    const okGet = await getJob(new NextRequest('http://localhost/api/jobs/job_guest_a'), {
      params: Promise.resolve({ id: 'job_guest_a' }),
    })
    assert.equal(okGet.status, 200)

    const okExp = await exportJob(new NextRequest('http://localhost/api/jobs/job_guest_a/export?format=csv'), {
      params: Promise.resolve({ id: 'job_guest_a' }),
    })
    assert.equal(okExp.status, 200)
    assert.match(await okExp.text(), /G-001/)

    const okConf = await confirmJob(
      new NextRequest('http://localhost/api/jobs/job_guest_a/confirm', {
        method: 'POST',
        body: JSON.stringify({ selected_fields: ['invoice_no'], template_id: 'tmpl_org_b' }),
      }),
      { params: Promise.resolve({ id: 'job_guest_a' }) },
    )
    assert.equal(okConf.status, 202)
    const updated = await fakeDb.job.findUnique({ where: { id: 'job_guest_a' } })
    assert.equal(updated?.templateId, null)
  })

  it('forbids guests from supplying template_id on POST /api/jobs (401)', async () => {
    setRequestCookies({})
    const form = new FormData()
    form.append('file', new Blob(['%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n'], { type: 'application/pdf' }), 'test.pdf')
    form.append('template_id', 'tmpl_org_b')

    const res = await createJob(
      new NextRequest('http://localhost/api/jobs', {
        method: 'POST',
        body: form,
      }),
    )
    assert.equal(res.status, 401)
    assert.ok(setCookiesOut.length >= 1) // fresh valid UUID guest cookie generated
  })
})
