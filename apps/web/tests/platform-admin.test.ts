import assert from 'node:assert/strict'
import { describe, it, beforeEach, afterEach } from 'node:test'
import { isPlatformAdminEmail, platformAdminEmails } from '../src/backend/platform-admin-emails'

describe('platform-admin', () => {
  const prev = process.env.PLATFORM_ADMIN_EMAILS

  beforeEach(() => {
    process.env.PLATFORM_ADMIN_EMAILS = 'ops@nunexa.test, Admin@Example.com '
  })

  afterEach(() => {
    if (prev === undefined) delete process.env.PLATFORM_ADMIN_EMAILS
    else process.env.PLATFORM_ADMIN_EMAILS = prev
  })

  it('parses allowlist emails case-insensitively', () => {
    const set = platformAdminEmails()
    assert.equal(set.has('ops@nunexa.test'), true)
    assert.equal(set.has('admin@example.com'), true)
    assert.equal(set.has('someone@else.com'), false)
  })

  it('never treats org roles via email helper alone', () => {
    assert.equal(isPlatformAdminEmail('ops@nunexa.test'), true)
    assert.equal(isPlatformAdminEmail('member@company.com'), false)
    assert.equal(isPlatformAdminEmail(null), false)
  })
})
