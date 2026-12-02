import './test-harness'
import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { fakeDb } from './fake-db'
import { setActiveSession } from './mock-next-auth'
import { hashInviteToken, newInviteToken } from '@/backend/invites'
import { POST as acceptInvite } from '@/app/api/org/invites/accept/route'
import { GET as listPayments } from '@/app/api/platform/payments/route'
import { GET as listAudit } from '@/app/api/platform/audit/route'
import { GET as platformOverview } from '@/app/api/platform/overview/route'

const prevAdminEmails = process.env.PLATFORM_ADMIN_EMAILS

async function seedOrg() {
  await fakeDb.organization.create({
    data: { id: 'org_m7', name: 'M7 Org', status: 'active', retentionDays: 90 },
  })
  await fakeDb.organization.create({
    data: { id: 'org_personal', name: 'Invitee Personal', status: 'active', retentionDays: 90 },
  })
  await fakeDb.user.create({
    data: { id: 'u_admin', email: 'admin@m7.test', passwordHash: 'x', status: 'active' },
  })
  await fakeDb.user.create({
    data: { id: 'u_invitee', email: 'invitee@m7.test', passwordHash: 'x', status: 'active' },
  })
  await fakeDb.user.create({
    data: { id: 'u_ops', email: 'ops@nunexa.test', passwordHash: 'x', status: 'active' },
  })
  await fakeDb.organizationMember.create({
    data: { id: 'om_admin', organizationId: 'org_m7', userId: 'u_admin', role: 'admin' },
  })
  await fakeDb.organizationMember.create({
    data: { id: 'om_ops', organizationId: 'org_m7', userId: 'u_ops', role: 'member' },
  })
  await fakeDb.organizationMember.create({
    data: {
      id: 'om_invitee_personal',
      organizationId: 'org_personal',
      userId: 'u_invitee',
      role: 'admin',
    },
  })
}

describe('M7: Invite accept', () => {
  beforeEach(async () => {
    fakeDb.reset()
    setActiveSession(null)
    await seedOrg()
  })

  it('accepts a pending invite when signed-in email matches', async () => {
    const token = newInviteToken()
    await fakeDb.organizationInvite.create({
      data: {
        id: 'inv_1',
        organizationId: 'org_m7',
        email: 'invitee@m7.test',
        role: 'member',
        tokenHash: hashInviteToken(token),
        status: 'pending',
        invitedByUserId: 'u_admin',
        expiresAt: new Date(Date.now() + 86400_000),
      },
    })

    setActiveSession({
      user: {
        id: 'u_invitee',
        email: 'invitee@m7.test',
        organizationId: 'org_personal',
        role: 'admin',
      },
    })

    const res = await acceptInvite(
      new NextRequest('http://localhost/api/org/invites/accept', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
      }),
    )
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.ok, true)
    assert.equal(body.organization_id, 'org_m7')
    assert.equal(body.role, 'member')

    const membership = await fakeDb.organizationMember.findFirst({
      where: { organizationId: 'org_m7', userId: 'u_invitee' },
    })
    assert.ok(membership)
    assert.equal(membership.role, 'member')
  })

  it('rejects when signed-in email does not match invite', async () => {
    const token = newInviteToken()
    await fakeDb.organizationInvite.create({
      data: {
        id: 'inv_2',
        organizationId: 'org_m7',
        email: 'invitee@m7.test',
        role: 'viewer',
        tokenHash: hashInviteToken(token),
        status: 'pending',
        invitedByUserId: 'u_admin',
        expiresAt: new Date(Date.now() + 86400_000),
      },
    })

    setActiveSession({
      user: { id: 'u_admin', email: 'admin@m7.test', organizationId: 'org_m7', role: 'admin' },
    })
    const res = await acceptInvite(
      new NextRequest('http://localhost/api/org/invites/accept', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token }),
      }),
    )
    assert.equal(res.status, 403)
  })

  it('rejects API-key auth for invite accept', async () => {
    const res = await acceptInvite(
      new NextRequest('http://localhost/api/org/invites/accept', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer nx_live_fake',
        },
        body: JSON.stringify({ token: 'inv_x' }),
      }),
    )
    // Invalid key → 401; valid key would be 403. Either way session is required.
    assert.ok(res.status === 401 || res.status === 403)
  })
})

describe('M7: Platform payments + audit gates', () => {
  beforeEach(async () => {
    fakeDb.reset()
    setActiveSession(null)
    process.env.PLATFORM_ADMIN_EMAILS = 'ops@nunexa.test'
    await seedOrg()
    await fakeDb.paymentEvent.create({
      data: {
        id: 'pe_1',
        provider: 'razorpay',
        providerEventId: 'evt_m7_1',
        eventType: 'payment.captured',
        organizationId: 'org_m7',
        amountPaise: 49900,
        currency: 'INR',
        status: 'processed',
        payloadHash: 'abc',
      },
    })
    await fakeDb.auditLog.create({
      data: {
        id: 'al_1',
        organizationId: 'org_m7',
        actorId: 'u_admin',
        actorType: 'user',
        action: 'org.invite_created',
        resourceType: 'organization_invite',
        resourceId: 'inv_x',
      },
    })
  })

  afterEach(() => {
    if (prevAdminEmails === undefined) delete process.env.PLATFORM_ADMIN_EMAILS
    else process.env.PLATFORM_ADMIN_EMAILS = prevAdminEmails
  })

  it('org admin cannot access platform payments or audit', async () => {
    setActiveSession({
      user: { id: 'u_admin', email: 'admin@m7.test', organizationId: 'org_m7', role: 'admin' },
    })
    const payments = await listPayments(new NextRequest('http://localhost/api/platform/payments'))
    const audit = await listAudit(new NextRequest('http://localhost/api/platform/audit'))
    const overview = await platformOverview(new NextRequest('http://localhost/api/platform/overview'))
    assert.equal(payments.status, 403)
    assert.equal(audit.status, 403)
    assert.equal(overview.status, 403)
  })

  it('platform admin can list payments and audit without metadata payloads', async () => {
    setActiveSession({
      user: { id: 'u_ops', email: 'ops@nunexa.test', organizationId: 'org_m7', role: 'member' },
    })
    const payments = await listPayments(new NextRequest('http://localhost/api/platform/payments'))
    assert.equal(payments.status, 200)
    const pBody = await payments.json()
    assert.equal(pBody.payments.length, 1)
    assert.equal(pBody.payments[0].amount_paise, 49900)
    assert.equal(pBody.payments[0].status, 'processed')
    assert.equal('payload' in pBody.payments[0], false)

    const audit = await listAudit(new NextRequest('http://localhost/api/platform/audit'))
    assert.equal(audit.status, 200)
    const aBody = await audit.json()
    assert.equal(aBody.events.length, 1)
    assert.equal(aBody.events[0].action, 'org.invite_created')
    assert.equal('metadata' in aBody.events[0], false)
    assert.equal('metadata_json' in aBody.events[0], false)
  })
})
