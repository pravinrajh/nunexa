import './test-harness'
import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { fakeDb } from './fake-db'
import { POST as postJobEvents } from '@/app/api/internal/job-events/route'
import { GET as getOps, POST as postOps } from '@/app/api/internal/ops/route'
import { timingSafeSecretMatch, triggerWorkerJob } from '@/backend/internal-auth'

const ENV_SNAPSHOT = { ...process.env }

describe('Step 3: Worker & internal endpoint authentication', () => {
  beforeEach(async () => {
    fakeDb.reset()
    delete process.env.INTERNAL_JOB_EVENT_SECRET
    delete process.env.INTERNAL_SERVICE_SECRET
    delete process.env.NEXTAUTH_SECRET

    await fakeDb.organization.create({ data: { id: 'org_1', name: 'Org 1', status: 'active' } })
    await fakeDb.job.create({
      data: {
        id: 'job_int_1',
        organizationId: 'org_1',
        channel: 'b2c',
        mode: 'selected_fields',
        fileName: 'doc.pdf',
        fileSize: 100,
        mimeType: 'application/pdf',
        storageKey: 'job_int_1/doc.pdf',
        status: 'completed',
        pageCount: 1,
        billablePages: 1,
      },
    })
  })

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in ENV_SNAPSHOT)) delete process.env[key]
    }
    Object.assign(process.env, ENV_SNAPSHOT)
  })

  it('fails closed (503) when INTERNAL_JOB_EVENT_SECRET is unset, even if NEXTAUTH_SECRET is set', async () => {
    process.env.NEXTAUTH_SECRET = 'shared-nextauth-secret'

    const ev = await postJobEvents(
      new NextRequest('http://localhost/api/internal/job-events', {
        method: 'POST',
        headers: { 'x-internal-secret': 'shared-nextauth-secret' },
        body: JSON.stringify({ job_id: 'job_int_1', event: 'extraction.completed' }),
      }),
    )
    assert.equal(ev.status, 503)

    const opsPost = await postOps(
      new NextRequest('http://localhost/api/internal/ops', {
        method: 'POST',
        headers: { 'x-internal-secret': 'shared-nextauth-secret' },
        body: JSON.stringify({ actions: ['sweep'] }),
      }),
    )
    assert.equal(opsPost.status, 503)

    const opsGet = await getOps(
      new NextRequest('http://localhost/api/internal/ops', {
        headers: { 'x-internal-secret': 'shared-nextauth-secret' },
      }),
    )
    assert.equal(opsGet.status, 503)
  })

  it('rejects NEXTAUTH_SECRET when dedicated INTERNAL_JOB_EVENT_SECRET is configured (401)', async () => {
    process.env.NEXTAUTH_SECRET = 'nextauth-only'
    process.env.INTERNAL_JOB_EVENT_SECRET = 'dedicated-internal-secret'

    const ev = await postJobEvents(
      new NextRequest('http://localhost/api/internal/job-events', {
        method: 'POST',
        headers: { 'x-internal-secret': 'nextauth-only' },
        body: JSON.stringify({ job_id: 'job_int_1', event: 'extraction.completed' }),
      }),
    )
    assert.equal(ev.status, 401)

    const ops = await postOps(
      new NextRequest('http://localhost/api/internal/ops', {
        method: 'POST',
        headers: { 'x-internal-secret': 'nextauth-only' },
        body: JSON.stringify({ actions: ['sweep'] }),
      }),
    )
    assert.equal(ops.status, 401)
  })

  it('rejects secrets passed in URL query parameters (400 QUERY_SECRET_DISALLOWED)', async () => {
    process.env.INTERNAL_JOB_EVENT_SECRET = 'dedicated-internal-secret'

    const res = await getOps(
      new NextRequest('http://localhost/api/internal/ops?secret=dedicated-internal-secret'),
    )
    assert.equal(res.status, 400)
    const body = await res.json()
    assert.equal(body.error.code, 'QUERY_SECRET_DISALLOWED')
  })

  it('accepts valid dedicated X-Internal-Secret header on job-events and ops', async () => {
    process.env.INTERNAL_JOB_EVENT_SECRET = 'dedicated-internal-secret'

    const ev = await postJobEvents(
      new NextRequest('http://localhost/api/internal/job-events', {
        method: 'POST',
        headers: { 'x-internal-secret': 'dedicated-internal-secret' },
        body: JSON.stringify({ job_id: 'job_int_1', event: 'extraction.completed' }),
      }),
    )
    assert.equal(ev.status, 200)

    const opsPost = await postOps(
      new NextRequest('http://localhost/api/internal/ops', {
        method: 'POST',
        headers: { 'x-internal-secret': 'dedicated-internal-secret' },
        body: JSON.stringify({ actions: ['sweep', 'retention'] }),
      }),
    )
    assert.equal(opsPost.status, 200)

    const opsGet = await getOps(
      new NextRequest('http://localhost/api/internal/ops', {
        headers: { 'x-internal-secret': 'dedicated-internal-secret' },
      }),
    )
    assert.equal(opsGet.status, 200)
  })

  it('compares secrets timing-safely and attaches X-Internal-Secret when triggering worker', async () => {
    assert.equal(timingSafeSecretMatch('abc', 'abc'), true)
    assert.equal(timingSafeSecretMatch('abc', 'abcd'), false)
    assert.equal(timingSafeSecretMatch('abc', ''), false)

    const calls: Array<{ url: string; headers?: Record<string, string> }> = []
    const origFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        headers: (init?.headers as Record<string, string>) || {},
      })
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as typeof fetch

    try {
      process.env.WORKER_URL = 'http://worker.internal:8000'
      process.env.INTERNAL_JOB_EVENT_SECRET = 'worker-secret-123'
      triggerWorkerJob('job_abc')
      await new Promise((r) => setTimeout(r, 10))
      assert.equal(calls.length, 1)
      assert.equal(calls[0].url, 'http://worker.internal:8000/jobs/job_abc/process')
      assert.equal(calls[0].headers?.['X-Internal-Secret'], 'worker-secret-123')
    } finally {
      globalThis.fetch = origFetch
    }
  })
})
