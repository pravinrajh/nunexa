import './test-harness'
import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { NextRequest } from 'next/server'
import bcrypt from 'bcryptjs'
import { fakeDb } from './fake-db'
import { setActiveSession } from './mock-next-auth'
import { setRequestCookies } from './mock-next-headers'
import {
  RateLimitConfigurationError,
  TcpRedisRateLimitProvider,
  UpstashRedisRateLimitProvider,
  extractClientIp,
  resetRateLimitProvider,
  resolveRateLimitBackend,
  setRateLimitProviderForTests,
} from '@/backend/rate-limit'
import { authOptions } from '@/backend/auth'
import { createApiKey } from '@/backend/api-keys'
import { POST as signup } from '@/app/api/auth/signup/route'
import { POST as nextAuthPost } from '@/app/api/auth/[...nextauth]/route'
import { POST as createJob } from '@/app/api/jobs/route'
import { POST as confirmJob } from '@/app/api/jobs/[id]/confirm/route'
import { GET as listExtractions, POST as createExtraction } from '@/app/api/v1/extractions/route'
import { POST as createWebhook } from '@/app/api/v1/webhooks/route'
import { POST as checkout } from '@/app/api/billing/checkout/route'
import { POST as confirmBilling } from '@/app/api/billing/confirm/route'

function createUpstashMockServer() {
  const counters = new Map<string, { count: number; expiresAt: number }>()
  const seenKeys: string[] = []
  let failRequests = false

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
    req.on('end', () => {
      if (failRequests) {
        res.statusCode = 500
        res.end(JSON.stringify({ error: 'Redis unavailable' }))
        return
      }
      if (req.headers.authorization !== 'Bearer test-upstash-token') {
        res.statusCode = 401
        res.end(JSON.stringify({ error: 'Unauthorized' }))
        return
      }
      const cmd = JSON.parse(Buffer.concat(chunks).toString('utf8')) as string[]
      // ["EVAL", script, "1", key, windowMs]
      const key = String(cmd[3] || '')
      const windowMs = Number(cmd[4] || 60000)
      seenKeys.push(key)
      const now = Date.now()
      let entry = counters.get(key)
      if (!entry || entry.expiresAt <= now) {
        entry = { count: 0, expiresAt: now + windowMs }
        counters.set(key, entry)
      }
      entry.count += 1
      const pttl = Math.max(1000, entry.expiresAt - now)
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ result: [entry.count, pttl] }))
    })
  })

  return {
    counters,
    seenKeys,
    setFailRequests: (v: boolean) => {
      failRequests = v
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

describe('Phase 2 WS2: Distributed rate limiting, proxy IP trust & prod fail-closed policy', () => {
  let savedEnv: NodeJS.ProcessEnv

  beforeEach(() => {
    savedEnv = { ...process.env }
    delete process.env.UPSTASH_REDIS_REST_URL
    delete process.env.UPSTASH_REDIS_REST_TOKEN
    delete process.env.REDIS_URL
    delete process.env.RATE_LIMIT_PROVIDER
    delete process.env.ALLOW_IN_MEMORY_RATE_LIMIT_IN_PROD
    delete process.env.TRUSTED_PROXY_MODE
    delete process.env.TRUSTED_PROXY_COUNT
    resetRateLimitProvider()
    setRateLimitProviderForTests(null)
    fakeDb.reset()
    setActiveSession(null)
    setRequestCookies({})
  })

  afterEach(() => {
    resetRateLimitProvider()
    setRateLimitProviderForTests(null)
    process.env = savedEnv
  })

  it('respects trusted proxy config and blocks X-Forwarded-For spoofing', () => {
    // 1) Default (untrusted proxy): rotating XFF cannot change extracted IP
    const spoofA = new Headers({ 'x-forwarded-for': '1.1.1.1', 'x-real-ip': '2.2.2.2' })
    const spoofB = new Headers({ 'x-forwarded-for': '9.9.9.9', 'x-real-ip': '8.8.8.8' })
    assert.equal(extractClientIp(spoofA), 'untrusted-proxy')
    assert.equal(extractClientIp(spoofB), 'untrusted-proxy')

    // 2) Trusted reverse proxy with 1 hop: reads rightmost IP, ignoring attacker-prepended IP
    process.env.TRUSTED_PROXY_MODE = 'xff'
    process.env.TRUSTED_PROXY_COUNT = '1'
    const proxyHeaders = new Headers({
      'x-forwarded-for': '8.8.8.8, 198.51.100.42',
    })
    assert.equal(extractClientIp(proxyHeaders), '198.51.100.42')

    // 3) Netlify & Cloudflare dedicated platform headers
    process.env.TRUSTED_PROXY_MODE = 'netlify'
    assert.equal(
      extractClientIp(new Headers({ 'x-nf-client-connection-ip': '203.0.113.10', 'x-forwarded-for': '1.2.3.4' })),
      '203.0.113.10',
    )
    process.env.TRUSTED_PROXY_MODE = 'cloudflare'
    assert.equal(
      extractClientIp(new Headers({ 'cf-connecting-ip': '203.0.113.55', 'x-forwarded-for': '1.2.3.4' })),
      '203.0.113.55',
    )
  })

  it('enforces multi-instance shared state over Upstash REST and TcpRedis provider Lua contract without storing secrets', async () => {
    const upstash = createUpstashMockServer()
    const url = await upstash.listen()
    try {
      const instanceA = new UpstashRedisRateLimitProvider(url, 'test-upstash-token')
      const instanceB = new UpstashRedisRateLimitProvider(url, 'test-upstash-token')

      const d1 = await instanceA.consume('rl:v1:test:ip:hash1', 2, 60)
      const d2 = await instanceB.consume('rl:v1:test:ip:hash1', 2, 60)
      const d3 = await instanceA.consume('rl:v1:test:ip:hash1', 2, 60)
      assert.equal(d1.ok, true)
      assert.equal(d2.ok, true)
      assert.equal(d3.ok, false)
      assert.ok(d3.retryAfter >= 1)

      // Also verify TcpRedisRateLimitProvider Lua EVAL evaluation with mock ioredis client
      const sharedRedisCounts = new Map<string, number>()
      const fakeRedisClient = {
        status: 'ready',
        connect: async () => {},
        eval: async (_script: string, _numKeys: number, key: string, windowMs: string) => {
          const next = (sharedRedisCounts.get(key) ?? 0) + 1
          sharedRedisCounts.set(key, next)
          return [next, Number(windowMs)]
        },
        quit: async () => 'OK',
        disconnect: () => {},
      }
      const tcp1 = new TcpRedisRateLimitProvider('redis://127.0.0.1:6379', fakeRedisClient as never)
      const tcp2 = new TcpRedisRateLimitProvider('redis://127.0.0.1:6379', fakeRedisClient as never)
      assert.equal((await tcp1.consume('rl:tcp:k', 1, 60)).ok, true)
      assert.equal((await tcp2.consume('rl:tcp:k', 1, 60)).ok, false)
    } finally {
      await upstash.close()
    }
  })

  it('throttles signup, login, guest uploads, job confirm, billing, webhooks, and v1 org-shared limits', async () => {
    const upstash = createUpstashMockServer()
    const url = await upstash.listen()
    try {
      process.env.UPSTASH_REDIS_REST_URL = url
      process.env.UPSTASH_REDIS_REST_TOKEN = 'test-upstash-token'
      process.env.TRUSTED_PROXY_MODE = 'xff'
      process.env.TRUSTED_PROXY_COUNT = '1'
      process.env.RL_SIGNUP_LIMIT = '2'
      process.env.RL_LOGIN_LIMIT = '2'
      process.env.RL_LOGIN_ACCOUNT_LIMIT = '2'
      process.env.RL_GUEST_UPLOAD_LIMIT = '1'
      process.env.RL_JOB_CONFIRM_LIMIT = '1'
      process.env.RL_V1_EXTRACT_LIMIT = '5'
      process.env.RL_V1_ORG_EXTRACT_LIMIT = '2'
      process.env.RL_WEBHOOK_REGISTER_LIMIT = '1'
      process.env.RL_BILLING_LIMIT = '1'
      process.env.RL_BILLING_CONFIRM_LIMIT = '1'
      resetRateLimitProvider()

      // 1) Signup throttling (spoofed XFF prefix cannot bypass rightmost trusted IP)
      for (let i = 0; i < 2; i++) {
        const res = await signup(
          new NextRequest('http://localhost/api/auth/signup', {
            method: 'POST',
            headers: { 'x-forwarded-for': `10.0.0.${i}, 198.51.100.9` },
            body: JSON.stringify({
              email: `s${i}@example.com`,
              password: 'Password123!',
            }),
          }),
        )
        assert.equal(res.status, 201)
      }
      const signup429 = await signup(
        new NextRequest('http://localhost/api/auth/signup', {
          method: 'POST',
          headers: { 'x-forwarded-for': '10.0.0.99, 198.51.100.9' },
          body: JSON.stringify({
            email: 's99@example.com',
            password: 'Password123!',
          }),
        }),
      )
      assert.equal(signup429.status, 429)
      assert.ok(signup429.headers.get('retry-after'))
      assert.equal(signup429.headers.get('x-ratelimit-remaining'), '0')

      // Ensure raw emails never appear in Redis keys
      assert.equal(
        upstash.seenKeys.some((k) => k.includes('@example.com') || k.includes('198.51.100.9')),
        false,
      )

      // 2) Login throttling via NextAuth POST + Credentials authorize()
      const loginReq = () =>
        new NextRequest('http://localhost/api/auth/callback/credentials', {
          method: 'POST',
          headers: { 'x-forwarded-for': '203.0.113.7' },
          body: new URLSearchParams({ email: 's0@example.com', password: 'wrong' }),
        })
      await nextAuthPost(loginReq(), {})
      await nextAuthPost(loginReq(), {})
      const login429 = await nextAuthPost(loginReq(), {})
      assert.equal(login429.status, 429)

      // Direct authorize() per-account limit even with different IPs
      const credsProvider = authOptions.providers[0] as unknown as {
        authorize: (c: Record<string, string>, r: { headers?: Record<string, string> }) => Promise<unknown>
      }
      const pwHash = await bcrypt.hash('ValidPass123!', 4)
      await fakeDb.user.create({
        data: { id: 'u_login', email: 'target@example.com', passwordHash: pwHash, status: 'active' },
      })
      assert.equal(
        await credsProvider.authorize(
          { email: 'target@example.com', password: 'bad' },
          { headers: { 'x-forwarded-for': '192.0.2.1' } },
        ),
        null,
      )
      assert.equal(
        await credsProvider.authorize(
          { email: 'target@example.com', password: 'bad' },
          { headers: { 'x-forwarded-for': '192.0.2.2' } },
        ),
        null,
      )
      // 3rd attempt even with VALID password is blocked because account limit (2) tripped
      assert.equal(
        await credsProvider.authorize(
          { email: 'target@example.com', password: 'ValidPass123!' },
          { headers: { 'x-forwarded-for': '192.0.2.3' } },
        ),
        null,
      )

      // 3) Guest upload throttling BEFORE GuestSession creation
      const makeUploadForm = () => {
        const f = new FormData()
        f.append('file', new Blob(['%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n'], { type: 'application/pdf' }), 'g.pdf')
        return f
      }
      const g1 = await createJob(
        new NextRequest('http://localhost/api/jobs', {
          method: 'POST',
          headers: { 'x-forwarded-for': '198.51.100.77' },
          body: makeUploadForm(),
        }),
      )
      assert.equal(g1.status, 202)
      const g2 = await createJob(
        new NextRequest('http://localhost/api/jobs', {
          method: 'POST',
          headers: { 'x-forwarded-for': '198.51.100.77' },
          body: makeUploadForm(),
        }),
      )
      assert.equal(g2.status, 429)

      // 4) Org-level shared rate limiting across TWO distinct API keys & confirm / webhook / billing throttling
      await fakeDb.organization.create({ data: { id: 'org_rl', name: 'RL Org', status: 'active' } })
      await fakeDb.template.create({
        data: {
          id: 'tmpl_rl',
          organizationId: 'org_rl',
          name: 'Published',
          documentType: 'invoice',
          fieldsJson: JSON.stringify([{ name: 'total', type: 'string' }]),
          isPublished: true,
          version: 1,
        },
      })
      const key1 = await createApiKey('org_rl', 'k1')
      const key2 = await createApiKey('org_rl', 'k2')

      const makeV1Form = () => {
        const f = new FormData()
        f.append('file', new Blob(['%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n'], { type: 'application/pdf' }), 'b.pdf')
        f.append('template_id', 'tmpl_rl')
        return f
      }
      const e1 = await createExtraction(
        new NextRequest('http://localhost/api/v1/extractions', {
          method: 'POST',
          headers: { authorization: `Bearer ${key1.api_key}` },
          body: makeV1Form(),
        }),
      )
      assert.equal(e1.status, 202)
      const e2 = await createExtraction(
        new NextRequest('http://localhost/api/v1/extractions', {
          method: 'POST',
          headers: { authorization: `Bearer ${key2.api_key}` },
          body: makeV1Form(),
        }),
      )
      assert.equal(e2.status, 202)
      // 3rd call across org (using key1 or key2) hits org cap = 2
      const e3 = await createExtraction(
        new NextRequest('http://localhost/api/v1/extractions', {
          method: 'POST',
          headers: { authorization: `Bearer ${key2.api_key}` },
          body: makeV1Form(),
        }),
      )
      assert.equal(e3.status, 429)

      // Raw API secrets never stored in rate limit keys
      assert.equal(
        upstash.seenKeys.some((k) => k.includes(key1.api_key) || k.includes(key2.api_key)),
        false,
      )

      // Webhook registration throttling
      const w1 = await createWebhook(
        new NextRequest('http://localhost/api/v1/webhooks', {
          method: 'POST',
          headers: { authorization: `Bearer ${key1.api_key}` },
          body: JSON.stringify({ url: 'https://93.184.216.34/1' }),
        }),
      )
      assert.equal(w1.status, 201)
      const w2 = await createWebhook(
        new NextRequest('http://localhost/api/v1/webhooks', {
          method: 'POST',
          headers: { authorization: `Bearer ${key1.api_key}` },
          body: JSON.stringify({ url: 'https://93.184.216.34/2' }),
        }),
      )
      assert.equal(w2.status, 429)

      // Job confirm & billing checkout/confirm throttling
      await fakeDb.job.create({
        data: {
          id: 'job_c1',
          organizationId: 'org_rl',
          userId: 'u_admin',
          fileName: 'a.pdf',
          fileSize: 10,
          mimeType: 'application/pdf',
          storageKey: 'uploads/org_org_rl/job_c1/a.pdf',
          status: 'awaiting_selection',
        },
      })
      setActiveSession({ user: { id: 'u_admin', organizationId: 'org_rl', role: 'admin' } })
      const c1 = await confirmJob(
        new NextRequest('http://localhost/api/jobs/job_c1/confirm', {
          method: 'POST',
          body: JSON.stringify({ selected_fields: ['total'] }),
        }),
        { params: Promise.resolve({ id: 'job_c1' }) },
      )
      assert.equal(c1.status, 202)
      const c2 = await confirmJob(
        new NextRequest('http://localhost/api/jobs/job_c1/confirm', {
          method: 'POST',
          body: JSON.stringify({ selected_fields: ['total'] }),
        }),
        { params: Promise.resolve({ id: 'job_c1' }) },
      )
      assert.equal(c2.status, 429)

      const existingStarter = await fakeDb.plan.findUnique({ where: { code: 'starter' } })
      if (!existingStarter) {
        await fakeDb.plan.create({ data: { id: 'p_st', code: 'starter', name: 'Starter' } })
        await fakeDb.planLimit.create({
          data: { id: 'pl_st', planId: 'p_st', priceInrPaise: 49900, pagesGranted: 100 },
        })
      }
      const b1 = await checkout(
        new NextRequest('http://localhost/api/billing/checkout', {
          method: 'POST',
          body: JSON.stringify({ plan_code: 'starter' }),
        }),
      )
      assert.equal(b1.status, 201)
      const b2 = await checkout(
        new NextRequest('http://localhost/api/billing/checkout', {
          method: 'POST',
          body: JSON.stringify({ plan_code: 'starter' }),
        }),
      )
      assert.equal(b2.status, 429)

      const ord = (await b1.json()).checkout.order_id
      const bc1 = await confirmBilling(
        new NextRequest('http://localhost/api/billing/confirm', {
          method: 'POST',
          body: JSON.stringify({ order_id: ord }),
        }),
      )
      assert.equal(bc1.status, 200)
      const bc2 = await confirmBilling(
        new NextRequest('http://localhost/api/billing/confirm', {
          method: 'POST',
          body: JSON.stringify({ order_id: ord }),
        }),
      )
      assert.equal(bc2.status, 429)
    } finally {
      await upstash.close()
    }
  })

  it('never silently falls back to in-memory in production and fails closed on sensitive endpoints when Redis is down', async () => {
    // 1) Production without Redis -> throws configuration error & sensitive endpoints return 503
    ;(process.env as Record<string, string | undefined>).NODE_ENV = 'production'
    resetRateLimitProvider()
    assert.throws(() => resolveRateLimitBackend(), RateLimitConfigurationError)

    const prodSignup = await signup(
      new NextRequest('http://localhost/api/auth/signup', {
        method: 'POST',
        body: JSON.stringify({ email: 'prod@example.com', password: 'Password123!' }),
      }),
    )
    assert.equal(prodSignup.status, 503)
    assert.equal((await prodSignup.json()).error.code, 'RATE_LIMITER_UNAVAILABLE')

    // 2) Production with Upstash configured, but Upstash server throws 500 -> fail_closed vs fail_open
    const upstash = createUpstashMockServer()
    const url = await upstash.listen()
    try {
      upstash.setFailRequests(true)
      process.env.UPSTASH_REDIS_REST_URL = url
      process.env.UPSTASH_REDIS_REST_TOKEN = 'test-upstash-token'
      resetRateLimitProvider()

      await fakeDb.organization.create({ data: { id: 'org_down', name: 'Down Org', status: 'active' } })
      const k = await createApiKey('org_down', 'down-key')

      // Sensitive write endpoint -> fail_closed (503)
      const downPost = await createExtraction(
        new NextRequest('http://localhost/api/v1/extractions', {
          method: 'POST',
          headers: { authorization: `Bearer ${k.api_key}` },
        }),
      )
      assert.equal(downPost.status, 503)

      // Read endpoint -> fail_open (200)
      const downGet = await listExtractions(
        new NextRequest('http://localhost/api/v1/extractions', {
          headers: { authorization: `Bearer ${k.api_key}` },
        }),
      )
      assert.equal(downGet.status, 200)
    } finally {
      await upstash.close()
    }
  })
})
