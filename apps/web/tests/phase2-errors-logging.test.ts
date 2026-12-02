import './test-harness'
import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { fakeDb } from './fake-db'
import { setActiveSession } from './mock-next-auth'
import { logger, sanitizeLogValue, scrubSensitiveString } from '@/backend/logger'
import { getOrCreateRequestId } from '@/backend/http'
import { GET as getHealth } from '@/app/api/health/route'
import { POST as signup } from '@/app/api/auth/signup/route'
import { POST as createJob } from '@/app/api/jobs/route'
import { POST as createCheckout } from '@/app/api/billing/checkout/route'
import { POST as confirmCheckout } from '@/app/api/billing/confirm/route'
import { resetRateLimitProvider } from '@/backend/rate-limit'

const ENV_SNAPSHOT = { ...process.env }

describe('Phase 2 WS5: Production-safe error handling, correlation IDs & structured logging', () => {
  beforeEach(() => {
    fakeDb.reset()
    setActiveSession(null)
    resetRateLimitProvider()
  })

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in ENV_SNAPSHOT)) delete process.env[key]
    }
    Object.assign(process.env, ENV_SNAPSHOT)
  })

  it('scrubs credentials, API secrets, signatures, and KYC/document contents from logs', () => {
    const rawStr =
      'connect failed postgres://admin:supersecret@db.internal:5432/nunexa Bearer tok_abc nx_live_abcd1234_mysecret whsec_secret999 AKIA1234567890ABCDEF'
    const scrubbed = scrubSensitiveString(rawStr)
    assert.equal(scrubbed.includes('supersecret'), false)
    assert.equal(scrubbed.includes('tok_abc'), false)
    assert.equal(scrubbed.includes('mysecret'), false)
    assert.equal(scrubbed.includes('secret999'), false)
    assert.equal(scrubbed.includes('1234567890ABCDEF'), false)

    const sanitized = sanitizeLogValue({
      password: 'Password123!',
      api_key: 'nx_live_1234_secret',
      webhook_secret: 'whsec_xyz',
      signature: 'deadbeef',
      extractedJson: '{"aadhaar":"1234-5678-9012"}',
      aadhaar: '123456789012',
      organization_id: 'org_safe_1',
    }) as Record<string, unknown>

    assert.equal(sanitized.password, '[REDACTED]')
    assert.equal(sanitized.api_key, '[REDACTED]')
    assert.equal(sanitized.webhook_secret, '[REDACTED]')
    assert.equal(sanitized.signature, '[REDACTED]')
    assert.equal(sanitized.extractedJson, '[REDACTED]')
    assert.equal(sanitized.aadhaar, '[REDACTED]')
    assert.equal(sanitized.organization_id, 'org_safe_1')

    const captured: string[] = []
    const origError = console.error
    const origEnv = process.env.NODE_ENV
    Object.assign(process.env, { NODE_ENV: 'production' })
    console.error = (line?: unknown) => captured.push(String(line ?? ''))
    try {
      logger.error('unexpected_failure', {
        request_id: 'req-12345678',
        route: '/api/jobs',
        organization_id: 'org_1',
        job_id: 'job_1',
        error_category: 'storage',
        token: 'secret-token-value',
        error: new Error('fail at postgresql://user:pass@internal:5432/db'),
      })
    } finally {
      console.error = origError
      Object.assign(process.env, { NODE_ENV: origEnv })
    }

    assert.equal(captured.length, 1)
    const parsed = JSON.parse(captured[0])
    assert.equal(parsed.request_id, 'req-12345678')
    assert.equal(parsed.route, '/api/jobs')
    assert.equal(parsed.organization_id, 'org_1')
    assert.equal(parsed.job_id, 'job_1')
    assert.equal(parsed.error_category, 'storage')
    assert.equal(parsed.token, '[REDACTED]')
    assert.equal(JSON.stringify(parsed).includes(':pass@'), false)
    assert.equal((parsed.error as Record<string, unknown>).stack, undefined)
  })

  it('propagates valid X-Request-Id and rejects malformed log-injection headers', () => {
    const valid = getOrCreateRequestId({
      headers: new Headers({ 'x-request-id': 'req_trace-12345678' }),
    })
    assert.equal(valid, 'req_trace-12345678')

    const injected = getOrCreateRequestId({
      headers: { 'x-request-id': 'bad\ninjected=true' },
    })
    assert.notEqual(injected, 'bad\ninjected=true')
    assert.match(injected, /^[0-9a-f-]{36}$/i)

    const invalidChars = getOrCreateRequestId({
      headers: new Headers({ 'x-request-id': 'x <script>alert(1)</script>' }),
    })
    assert.match(invalidChars, /^[0-9a-f-]{36}$/i)
  })

  it('keeps /api/health minimal and strips raw DB errors', async () => {
    const okRes = await getHealth(
      new NextRequest('http://localhost/api/health', {
        headers: { 'x-request-id': 'health-check-0001' },
      }),
    )
    assert.equal(okRes.status, 200)
    assert.equal(okRes.headers.get('x-request-id'), 'health-check-0001')
    const okBody = await okRes.json()
    assert.deepEqual(okBody, { ok: true, service: 'nunexa-web', database: 'up' })

    const origQueryRaw = fakeDb.$queryRaw
    fakeDb.$queryRaw = async () => {
      throw new Error('ECONNREFUSED postgres://admin:secret@10.0.0.5:5432/nunexa')
    }
    const origError = console.error
    console.error = () => {}
    try {
      const failRes = await getHealth(new NextRequest('http://localhost/api/health'))
      assert.equal(failRes.status, 503)
      assert.ok(failRes.headers.get('x-request-id'))
      const failBody = await failRes.json()
      assert.deepEqual(failBody, { ok: false, service: 'nunexa-web', database: 'down' })
      assert.equal(JSON.stringify(failBody).includes('10.0.0.5'), false)
      assert.equal(JSON.stringify(failBody).includes('secret'), false)
    } finally {
      fakeDb.$queryRaw = origQueryRaw
      console.error = origError
    }
  })

  it('prevents raw err.message, paths, and DB internals from leaking on 500 errors across sensitive routes', async () => {
    const origError = console.error
    console.error = () => {}

    const origUserCreate = fakeDb.user.create
    fakeDb.user.create = async () => {
      throw new Error('PrismaClientKnownRequestError at /srv/app/node_modules/prisma: internal_db_password_leak')
    }
    try {
      const signupRes = await signup(
        new NextRequest('http://localhost/api/auth/signup', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-request-id': 'signup-err-0001',
          },
          body: JSON.stringify({
            email: 'safe-test@example.com',
            password: 'StrongPassword123',
            name: 'Tester',
          }),
        }),
      )
      assert.equal(signupRes.status, 500)
      assert.equal(signupRes.headers.get('x-request-id'), 'signup-err-0001')
      const body = await signupRes.json()
      assert.equal(body.error.code, 'INTERNAL')
      assert.equal(body.error.request_id, 'signup-err-0001')
      assert.equal(JSON.stringify(body).includes('/srv/app'), false)
      assert.equal(JSON.stringify(body).includes('internal_db_password_leak'), false)
    } finally {
      fakeDb.user.create = origUserCreate
    }

    // Checkout internal failure must not leak raw err.message
    await fakeDb.organization.create({ data: { id: 'org_err', name: 'ErrOrg', status: 'active' } })
    await fakeDb.user.create({
      data: { id: 'u_err', email: 'u_err@b.com', status: 'active' },
    })
    setActiveSession({ user: { id: 'u_err', organizationId: 'org_err', role: 'admin', email: 'u_err@b.com' } })

    const origSubCreate = fakeDb.subscription.create
    fakeDb.subscription.create = async () => {
      throw new Error('relation "Subscription" failed at postgresql://db:secret@internal:5432')
    }
    try {
      const coRes = await createCheckout(
        new NextRequest('http://localhost/api/billing/checkout', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-request-id': 'checkout-err-0001' },
          body: JSON.stringify({ plan_code: 'starter' }),
        }),
      )
      assert.equal(coRes.status, 500)
      const body = await coRes.json()
      assert.equal(body.error.request_id, 'checkout-err-0001')
      assert.equal(JSON.stringify(body).includes('postgresql://'), false)
      assert.equal(JSON.stringify(body).includes('secret'), false)
    } finally {
      fakeDb.subscription.create = origSubCreate
    }

    // Confirm unexpected DB exception must return 500 (not 400 with raw error)
    const origSubFind = fakeDb.subscription.findFirst
    fakeDb.subscription.findFirst = async () => {
      throw new Error('database pool exhausted at /var/lib/postgresql')
    }
    try {
      const cfRes = await confirmCheckout(
        new NextRequest('http://localhost/api/billing/confirm', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-request-id': 'confirm-err-0001' },
          body: JSON.stringify({ order_id: 'order_test_123' }),
        }),
      )
      assert.equal(cfRes.status, 500)
      const body = await cfRes.json()
      assert.equal(body.error.code, 'INTERNAL')
      assert.equal(body.error.request_id, 'confirm-err-0001')
      assert.equal(JSON.stringify(body).includes('/var/lib/postgresql'), false)
    } finally {
      fakeDb.subscription.findFirst = origSubFind
    }

    // Job upload unexpected DB error must not leak internals
    const origJobCreate = fakeDb.job.create
    fakeDb.job.create = async () => {
      throw new Error('SQLSTATE 42P01 at /opt/nunexa/prisma')
    }
    try {
      const form = new FormData()
      form.append('file', new File([Buffer.from('%PDF-1.4\n%test')], 'doc.pdf', { type: 'application/pdf' }))
      const jobRes = await createJob(
        new NextRequest('http://localhost/api/jobs', {
          method: 'POST',
          headers: { 'x-request-id': 'job-err-0001' },
          body: form,
        }),
      )
      assert.equal(jobRes.status, 500)
      const body = await jobRes.json()
      assert.equal(body.error.code, 'INTERNAL')
      assert.equal(body.error.request_id, 'job-err-0001')
      assert.equal(JSON.stringify(body).includes('SQLSTATE'), false)
      assert.equal(JSON.stringify(body).includes('/opt/nunexa'), false)
    } finally {
      fakeDb.job.create = origJobCreate
      console.error = origError
    }
  })
})
