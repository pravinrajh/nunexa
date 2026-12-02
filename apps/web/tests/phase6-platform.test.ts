import './test-harness'
import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { fakeDb } from './fake-db'
import { setActiveSession } from './mock-next-auth'
import { createApiKey } from '@/backend/api-keys'
import { roleHasCapability, normalizeOrgRole, assertCapability } from '@/backend/rbac'
import { estimateJobCostPaise, buildProcessingMetrics } from '@/backend/ai-cost'
import { eventIdempotencyKey, recordPlatformEvent } from '@/backend/events'
import { signWebhookPayload } from '@/backend/webhooks'
import { ensureBuiltinWorkflows, startWorkflowRun, syncWorkflowWithJob } from '@/backend/workflows'
import { encodeCreatedAtCursor, decodeCreatedAtCursor, parseCursorPagination } from '@/backend/pagination'
import { GET as listMembers, PATCH as patchMember } from '@/app/api/org/members/route'
import { POST as createInvite } from '@/app/api/org/invites/route'
import { GET as listWorkflows } from '@/app/api/v1/workflows/route'
import { POST as startRun, GET as listRuns } from '@/app/api/v1/workflows/runs/route'
import { GET as getTemplateV1 } from '@/app/api/v1/templates/[id]/route'
import { GET as getMetrics } from '@/app/api/v1/metrics/route'
import { GET as listExtractions } from '@/app/api/v1/extractions/route'
import { PATCH as patchOrgSettings } from '@/app/api/org/settings/route'

async function seedBase() {
  await fakeDb.organization.create({ data: { id: 'org_1', name: 'Org 1', status: 'active', retentionDays: 90 } })
  await fakeDb.organization.create({ data: { id: 'org_2', name: 'Org 2', status: 'active' } })
  await fakeDb.user.create({
    data: { id: 'u_admin', email: 'admin@org1.com', passwordHash: 'x', status: 'active' },
  })
  await fakeDb.user.create({
    data: { id: 'u_viewer', email: 'viewer@org1.com', passwordHash: 'x', status: 'active' },
  })
  await fakeDb.user.create({
    data: { id: 'u_member', email: 'member@org1.com', passwordHash: 'x', status: 'active' },
  })
  await fakeDb.organizationMember.create({
    data: { id: 'om_admin', organizationId: 'org_1', userId: 'u_admin', role: 'admin' },
  })
  await fakeDb.organizationMember.create({
    data: { id: 'om_viewer', organizationId: 'org_1', userId: 'u_viewer', role: 'viewer' },
  })
  await fakeDb.organizationMember.create({
    data: { id: 'om_member', organizationId: 'org_1', userId: 'u_member', role: 'member' },
  })
  await fakeDb.template.create({
    data: {
      id: 'tmpl_1',
      organizationId: 'org_1',
      name: 'Invoice',
      documentType: 'invoice',
      fieldsJson: '[]',
      isPublished: true,
      version: 1,
    },
  })
  await fakeDb.job.create({
    data: {
      id: 'job_1',
      organizationId: 'org_1',
      userId: 'u_admin',
      channel: 'b2b',
      fileName: 'a.pdf',
      fileSize: 10,
      mimeType: 'application/pdf',
      storageKey: 'k1',
      status: 'completed',
      billablePages: 2,
      estimatedCostPaise: 15,
      totalProcessingMs: 1200,
      llmModelUsed: 'gemini-flash',
      completedAt: new Date(),
    },
  })
  await fakeDb.job.create({
    data: {
      id: 'job_org2',
      organizationId: 'org_2',
      channel: 'b2b',
      fileName: 'b.pdf',
      fileSize: 10,
      mimeType: 'application/pdf',
      storageKey: 'k2',
      status: 'completed',
      completedAt: new Date(),
    },
  })
}

describe('Phase 6: RBAC capabilities', () => {
  it('normalizes owner/developer synonyms and enforces capabilities', () => {
    assert.equal(normalizeOrgRole('owner'), 'admin')
    assert.equal(normalizeOrgRole('developer'), 'api')
    assert.equal(roleHasCapability('viewer', 'jobs.write'), false)
    assert.equal(roleHasCapability('viewer', 'jobs.read'), true)
    assert.equal(roleHasCapability('member', 'keys.manage'), false)
    assert.equal(roleHasCapability('admin', 'org.manage_members'), true)
    assert.equal(assertCapability('viewer', 'workflows.write').ok, false)
  })
})

describe('Phase 6: AI cost estimates', () => {
  it('estimates cost without claiming provider invoices', () => {
    const paise = estimateJobCostPaise({
      modelUsed: 'gemini-2.0-flash',
      tokensIn: 1500,
      tokensOut: 400,
      billablePages: 3,
      usedFallback: false,
    })
    assert.ok(paise > 0)
    const metrics = buildProcessingMetrics({
      modelUsed: 'gemini-2.0-flash',
      tokensIn: 1500,
      tokensOut: 400,
      billablePages: 3,
    })
    assert.equal(metrics.note, 'Estimated platform cost — not a provider invoice')
    assert.equal(estimateJobCostPaise({ modelUsed: 'rules:gst' }), 0)
  })
})

describe('Phase 6: Events + webhook signature', () => {
  beforeEach(async () => {
    fakeDb.reset()
    setActiveSession(null)
    await seedBase()
  })

  it('records platform events idempotently', async () => {
    const key = eventIdempotencyKey(['org_1', 'job_1', 'extraction.completed'])
    const a = await recordPlatformEvent({
      organizationId: 'org_1',
      jobId: 'job_1',
      eventType: 'extraction.completed',
      payload: { job_id: 'job_1', preview_markdown: 'SECRET' },
      idempotencyKey: key,
    })
    const b = await recordPlatformEvent({
      organizationId: 'org_1',
      jobId: 'job_1',
      eventType: 'extraction.completed',
      payload: { job_id: 'job_1' },
      idempotencyKey: key,
    })
    assert.equal(a.created, true)
    assert.equal(b.created, false)
    assert.equal(a.id, b.id)
    const row = await fakeDb.platformEvent.findUnique({ where: { id: a.id } })
    assert.ok(row)
    assert.ok(!String(row.payloadJson).includes('SECRET'))
  })

  it('signs webhook payloads with timestamp binding', () => {
    const sig = signWebhookPayload('whsec_test', 1700000000, '{"event":"extraction.completed"}')
    assert.match(sig, /^sha256=[a-f0-9]{64}$/)
  })
})

describe('Phase 6: Workflow engine', () => {
  beforeEach(async () => {
    fakeDb.reset()
    setActiveSession(null)
    await seedBase()
  })

  it('seeds builtins and syncs steps from completed job without re-extracting', async () => {
    await ensureBuiltinWorkflows('org_1')
    const defs = await fakeDb.workflowDefinition.findMany({ where: { organizationId: 'org_1' } })
    assert.ok(defs.length >= 4)
    const invoice = defs.find((d) => d.code === 'invoice_standard')
    assert.ok(invoice)

    const run = await startWorkflowRun({
      organizationId: 'org_1',
      workflowDefinitionId: String(invoice!.id),
      jobId: 'job_1',
      idempotencyKey: 'wf_idem_1',
    })
    const again = await startWorkflowRun({
      organizationId: 'org_1',
      workflowDefinitionId: String(invoice!.id),
      jobId: 'job_1',
      idempotencyKey: 'wf_idem_1',
    })
    assert.equal(run.id, again.id)

    const synced = await syncWorkflowWithJob(run.id)
    assert.equal(synced?.status, 'completed')
  })

  it('rejects cross-tenant workflow start', async () => {
    await ensureBuiltinWorkflows('org_1')
    const def = await fakeDb.workflowDefinition.findFirst({ where: { organizationId: 'org_1' } })
    await assert.rejects(
      () =>
        startWorkflowRun({
          organizationId: 'org_1',
          workflowDefinitionId: String(def!.id),
          jobId: 'job_org2',
        }),
      /Job not found/,
    )
  })
})

describe('Phase 6: Org members / invites / settings APIs', () => {
  beforeEach(async () => {
    fakeDb.reset()
    setActiveSession(null)
    await seedBase()
  })

  it('admin can list members; viewer cannot manage members', async () => {
    setActiveSession({ user: { id: 'u_admin', organizationId: 'org_1', role: 'admin' } })
    const listed = await listMembers(new NextRequest('http://localhost/api/org/members'))
    assert.equal(listed.status, 200)
    const body = await listed.json()
    assert.ok(body.members.length >= 3)

    setActiveSession({ user: { id: 'u_viewer', organizationId: 'org_1', role: 'viewer' } })
    const invite = await createInvite(
      new NextRequest('http://localhost/api/org/invites', {
        method: 'POST',
        body: JSON.stringify({ email: 'new@org1.com', role: 'member' }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(invite.status, 403)
  })

  it('admin can update retention settings', async () => {
    setActiveSession({ user: { id: 'u_admin', organizationId: 'org_1', role: 'admin' } })
    const res = await patchOrgSettings(
      new NextRequest('http://localhost/api/org/settings', {
        method: 'PATCH',
        body: JSON.stringify({ retention_days: 30 }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.retention_days, 30)
  })

  it('admin cannot demote self via PATCH', async () => {
    setActiveSession({ user: { id: 'u_admin', organizationId: 'org_1', role: 'admin' } })
    const res = await patchMember(
      new NextRequest('http://localhost/api/org/members', {
        method: 'PATCH',
        body: JSON.stringify({ user_id: 'u_admin', role: 'member' }),
        headers: { 'content-type': 'application/json' },
      }),
    )
    assert.equal(res.status, 400)
  })
})

describe('Phase 6: Developer API surface', () => {
  beforeEach(async () => {
    fakeDb.reset()
    setActiveSession(null)
    await seedBase()
  })

  it('supports template by id, workflows, metrics, and cursor pagination', async () => {
    const key = await createApiKey('org_1', 'p6', [
      'templates:read',
      'workflows:read',
      'workflows:write',
      'extract:read',
      'usage:read',
      'metrics:read',
    ])

    const tmpl = await getTemplateV1(
      new NextRequest('http://localhost/api/v1/templates/tmpl_1', {
        headers: { authorization: `Bearer ${key.api_key}` },
      }),
      { params: Promise.resolve({ id: 'tmpl_1' }) },
    )
    assert.equal(tmpl.status, 200)

    const cross = await getTemplateV1(
      new NextRequest('http://localhost/api/v1/templates/tmpl_1', {
        headers: { authorization: `Bearer ${key.api_key}` },
      }),
      { params: Promise.resolve({ id: 'missing' }) },
    )
    assert.equal(cross.status, 404)

    const wfs = await listWorkflows(
      new NextRequest('http://localhost/api/v1/workflows', {
        headers: { authorization: `Bearer ${key.api_key}` },
      }),
    )
    assert.equal(wfs.status, 200)
    const wfBody = await wfs.json()
    assert.ok(wfBody.workflows.length >= 4)

    const started = await startRun(
      new NextRequest('http://localhost/api/v1/workflows/runs', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key.api_key}`,
          'content-type': 'application/json',
          'idempotency-key': 'api_wf_1',
        },
        body: JSON.stringify({ job_id: 'job_1', workflow_code: 'invoice_standard' }),
      }),
    )
    assert.equal(started.status, 201)

    const runs = await listRuns(
      new NextRequest('http://localhost/api/v1/workflows/runs', {
        headers: { authorization: `Bearer ${key.api_key}` },
      }),
    )
    assert.equal(runs.status, 200)

    const metrics = await getMetrics(
      new NextRequest('http://localhost/api/v1/metrics?days=30', {
        headers: { authorization: `Bearer ${key.api_key}` },
      }),
    )
    assert.equal(metrics.status, 200)
    const m = await metrics.json()
    assert.ok(String(m.note).includes('not actual provider'))

    const list = await listExtractions(
      new NextRequest('http://localhost/api/v1/extractions?limit=1', {
        headers: { authorization: `Bearer ${key.api_key}` },
      }),
    )
    assert.equal(list.status, 200)
    const listBody = await list.json()
    assert.ok(Array.isArray(listBody.extractions))
    assert.ok('next_cursor' in listBody)
  })
})

describe('Phase 6: Pagination helpers', () => {
  it('round-trips cursors', () => {
    const now = new Date('2026-01-01T00:00:00.000Z')
    const enc = encodeCreatedAtCursor(now, 'abc')
    const dec = decodeCreatedAtCursor(enc)
    assert.ok(dec)
    assert.equal(dec.id, 'abc')
    assert.equal(dec.createdAt.toISOString(), now.toISOString())
    const page = parseCursorPagination(new URLSearchParams('limit=10&cursor=' + enc))
    assert.equal(page.limit, 10)
    assert.equal(page.cursor, enc)
  })
})
