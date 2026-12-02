import './test-harness'
import http from 'http'
import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { fakeDb } from './fake-db'
import {
  SsrfBlockedError,
  deliverSafeWebhook,
  isDisallowedIp,
  validateWebhookUrl,
} from '@/backend/ssrf'
import { POST as createWebhook } from '@/app/api/v1/webhooks/route'
import { POST as createExtraction } from '@/app/api/v1/extractions/route'
import { createApiKey } from '@/backend/api-keys'

const ENV_SNAPSHOT = { ...process.env }

function setNodeEnv(val: string) {
  ;(process.env as Record<string, string | undefined>).NODE_ENV = val
}

describe('Step 4: SSRF protection (URL, IP, DNS rebinding, redirect blocking)', () => {
  beforeEach(async () => {
    fakeDb.reset()
    delete process.env.ALLOW_LOCAL_WEBHOOKS
    setNodeEnv('test')

    await fakeDb.organization.create({ data: { id: 'org_1', name: 'Org 1', status: 'active' } })
    await fakeDb.template.create({
      data: {
        id: 'tmpl_pub',
        organizationId: 'org_1',
        name: 'Published Invoice',
        documentType: 'invoice',
        fieldsJson: JSON.stringify([{ name: 'invoice_no', type: 'string', required: true }]),
        isPublished: true,
        version: 1,
      },
    })
  })

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (!(key in ENV_SNAPSHOT)) delete process.env[key]
    }
    Object.assign(process.env, ENV_SNAPSHOT)
  })

  it('classifies private, loopback, link-local, metadata, CGNAT, and tunneled IPv4/IPv6 ranges as disallowed', () => {
    const blocked = [
      '0.0.0.0',
      '127.0.0.1',
      '127.255.255.254',
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.0.1',
      '169.254.169.254',
      '100.64.0.1',
      '100.100.100.200',
      '224.0.0.1',
      '255.255.255.255',
      '::',
      '::1',
      'fe80::1',
      'fc00::1',
      'fd00:ec2::254',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:169.254.169.254',
      '64:ff9b::127.0.0.1',
      '2002:7f00:0001::',
      '2001::1',
      'ff02::1',
    ]
    for (const ip of blocked) {
      assert.equal(isDisallowedIp(ip), true, `Expected ${ip} to be blocked`)
    }

    const allowed = ['93.184.216.34', '1.1.1.1', '8.8.8.8', '2606:4700:4700::1111']
    for (const ip of allowed) {
      assert.equal(isDisallowedIp(ip), false, `Expected ${ip} to be allowed`)
    }
  })

  it('blocks localhost, internal hostnames, numeric IP obfuscations, credentials, and non-HTTPS in prod', async () => {
    const blockedUrls = [
      'http://localhost:8000/jobs/x/process',
      'http://sub.localhost/hook',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://service.internal/admin',
      'http://nas.local/hook',
      'http://127.0.0.1:3000/api/internal/ops',
      'http://2130706433/hook', // decimal 127.0.0.1
      'http://0x7f000001/hook', // hex 127.0.0.1
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]:8000/hook',
      'http://[::ffff:127.0.0.1]/hook',
      'http://[fd00:ec2::254]/latest/meta-data/',
      'https://user:pass@hooks.example.com/hook',
      'file:///etc/passwd',
    ]
    for (const url of blockedUrls) {
      await assert.rejects(
        () => validateWebhookUrl(url, { resolveHost: async () => [{ address: '93.184.216.34', family: 4 }] }),
        SsrfBlockedError,
        `Expected ${url} to be rejected`,
      )
    }

    // Production requires HTTPS even for public domains
    setNodeEnv('production')
    await assert.rejects(
      () =>
        validateWebhookUrl('http://hooks.example.com/cb', {
          resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
        }),
      SsrfBlockedError,
    )

    // Legitimate HTTPS integration works in production
    const ok = await validateWebhookUrl('https://hooks.example.com/nunexa', {
      resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
    })
    assert.equal(ok.hostname, 'hooks.example.com')

    // Legitimate public IPv6 literal works
    const okV6 = await validateWebhookUrl('https://[2606:4700:4700::1111]/nunexa')
    assert.equal(okV6.hostname, '[2606:4700:4700::1111]')

    // Dual DNS record containing ANY private IP is rejected
    await assert.rejects(
      () =>
        validateWebhookUrl('https://dual.example.com/hook', {
          resolveHost: async () => [
            { address: '93.184.216.34', family: 4 },
            { address: '127.0.0.1', family: 4 },
          ],
        }),
      SsrfBlockedError,
    )
  })

  it('blocks DNS rebinding at connect time (first lookup public, connect-time lookup private)', async () => {
    let targetHit = false
    const server = http.createServer((_req, res) => {
      targetHit = true
      res.writeHead(200)
      res.end('ok')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }

    try {
      // Registration-time validation passes with public IP
      await validateWebhookUrl(`http://rebind.example.com:${port}/hook`, {
        resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
      })

      // Connect-time DNS flips to 127.0.0.1 -> blocked BEFORE TCP connect
      await assert.rejects(
        () =>
          deliverSafeWebhook(`http://rebind.example.com:${port}/hook`, {
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
            resolveHost: async () => [{ address: '127.0.0.1', family: 4 }],
          }),
        SsrfBlockedError,
      )
      assert.equal(targetHit, false)
    } finally {
      server.close()
    }
  })

  it('prevents redirect-based SSRF (302 -> internal/metadata URL is never followed)', async () => {
    let internalHit = false
    const internalTarget = http.createServer((_req, res) => {
      internalHit = true
      res.writeHead(200)
      res.end('secret-metadata')
    })
    await new Promise<void>((resolve) => internalTarget.listen(0, '127.0.0.1', resolve))
    const internalPort = (internalTarget.address() as { port: number }).port

    const redirector = http.createServer((_req, res) => {
      res.writeHead(302, { Location: `http://127.0.0.1:${internalPort}/latest/meta-data` })
      res.end()
    })
    await new Promise<void>((resolve) => redirector.listen(0, '127.0.0.1', resolve))
    const redirectPort = (redirector.address() as { port: number }).port

    try {
      // Allow local bypass ONLY for the test socket connection to redirector itself,
      // or simulate public DNS returning loopback? Here we test explicit redirect non-following:
      process.env.ALLOW_LOCAL_WEBHOOKS = 'true'
      const res = await deliverSafeWebhook(`http://127.0.0.1:${redirectPort}/hook`, {
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      assert.equal(res.status, 302)
      assert.equal(res.blockedRedirect, true)
      assert.equal(internalHit, false)
    } finally {
      redirector.close()
      internalTarget.close()
    }
  })

  it('rejects SSRF URLs on POST /api/v1/webhooks and POST /api/v1/extractions webhook_url override', async () => {
    const key = await createApiKey('org_1', 'ssrf-test')

    const hookRes = await createWebhook(
      new NextRequest('http://localhost/api/v1/webhooks', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key.api_key}` },
        body: JSON.stringify({ url: 'http://169.254.169.254/latest/meta-data/' }),
      }),
    )
    assert.equal(hookRes.status, 400)

    const form = new FormData()
    form.append('file', new Blob(['%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n'], { type: 'application/pdf' }), 'doc.pdf')
    form.append('template_id', 'tmpl_pub')
    form.append('webhook_url', 'http://127.0.0.1:8000/jobs/foo/process')

    const extRes = await createExtraction(
      new NextRequest('http://localhost/api/v1/extractions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key.api_key}` },
        body: form,
      }),
    )
    assert.equal(extRes.status, 400)
  })
})
