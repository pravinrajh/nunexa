import './test-harness'
import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { fakeDb } from './fake-db'
import { setActiveSession } from './mock-next-auth'
import { createApiKey } from '@/backend/api-keys'
import { GET as listWebhooks, POST as createWebhook } from '@/app/api/v1/webhooks/route'
import { DELETE as deleteWebhook } from '@/app/api/v1/webhooks/[id]/route'
import { GET as listKeys, POST as createKey } from '@/app/api/v1/api-keys/route'
import { DELETE as revokeKey } from '@/app/api/v1/api-keys/[id]/route'
import { GET as listV1Templates, POST as createV1Template } from '@/app/api/v1/templates/route'
import { GET as listExtractions, POST as createExtraction } from '@/app/api/v1/extractions/route'
import { GET as getExtraction } from '@/app/api/v1/extractions/[id]/route'
import { GET as exportExtraction } from '@/app/api/v1/extractions/[id]/export/route'
import { POST as confirmExtractionFields } from '@/app/api/v1/extractions/[id]/confirm-fields/route'
import { GET as getUsage } from '@/app/api/v1/usage/route'
import { GET as listTemplates, POST as createTemplate } from '@/app/api/templates/route'
import { PATCH as patchTemplate, DELETE as deleteTemplate } from '@/app/api/templates/[id]/route'
import { POST as publishTemplate } from '@/app/api/templates/[id]/publish/route'
import { POST as createUiJob } from '@/app/api/jobs/route'

describe('Step 5: API permissions, scopes, OrganizationMember RBAC & template publication', () => {
  beforeEach(async () => {
    fakeDb.reset()
    setActiveSession(null)

    await fakeDb.organization.create({ data: { id: 'org_1', name: 'Org 1', status: 'active' } })
    await fakeDb.organization.create({ data: { id: 'org_2', name: 'Org 2', status: 'active' } })
    await fakeDb.user.create({
      data: { id: 'u_admin', email: 'admin@org1.com', passwordHash: 'x', freeJobsUsed: 0, status: 'active' },
    })
    await fakeDb.user.create({
      data: { id: 'u_member', email: 'member@org1.com', passwordHash: 'x', freeJobsUsed: 0, status: 'active' },
    })
    await fakeDb.user.create({
      data: { id: 'u_api', email: 'api@org1.com', passwordHash: 'x', freeJobsUsed: 0, status: 'active' },
    })

    await fakeDb.template.create({
      data: {
        id: 'tmpl_draft',
        organizationId: 'org_1',
        name: 'Draft Schema',
        documentType: 'invoice',
        fieldsJson: JSON.stringify([{ name: 'invoice_no', type: 'string', required: true }]),
        isPublished: false,
        version: 1,
      },
    })
    await fakeDb.template.create({
      data: {
        id: 'tmpl_pub',
        organizationId: 'org_1',
        name: 'Published Schema',
        documentType: 'invoice',
        fieldsJson: JSON.stringify([{ name: 'invoice_no', type: 'string', required: true }]),
        isPublished: true,
        version: 1,
      },
    })
    await fakeDb.webhook.create({
      data: {
        id: 'wh_org1',
        organizationId: 'org_1',
        url: 'https://hooks.example.com/a',
        secret: 'whsec_test',
        events: 'extraction.completed',
        status: 'active',
      },
    })
    await fakeDb.webhook.create({
      data: {
        id: 'wh_org2',
        organizationId: 'org_2',
        url: 'https://hooks.example.com/b',
        secret: 'whsec_test_b',
        events: 'extraction.completed',
        status: 'active',
      },
    })
  })

  it('includes webhooks:read in default API key scopes and enforces scopes on all v1 routes', async () => {
    const defaultKey = await createApiKey('org_1', 'default')
    assert.ok(defaultKey.scopes.includes('webhooks:read'))
    assert.ok(defaultKey.scopes.includes('webhooks:write'))

    const readOnlyKey = await createApiKey('org_1', 'readonly', ['extract:read'])

    // Read-only key blocked on webhooks GET & DELETE, templates POST, extractions POST
    const whGetDenied = await listWebhooks(
      new NextRequest('http://localhost/api/v1/webhooks', {
        headers: { Authorization: `Bearer ${readOnlyKey.api_key}` },
      }),
    )
    assert.equal(whGetDenied.status, 403)

    const whDelDenied = await deleteWebhook(
      new NextRequest('http://localhost/api/v1/webhooks/wh_org1', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${readOnlyKey.api_key}` },
      }),
      { params: Promise.resolve({ id: 'wh_org1' }) },
    )
    assert.equal(whDelDenied.status, 403)

    const tmplPostDenied = await createV1Template(
      new NextRequest('http://localhost/api/v1/templates', {
        method: 'POST',
        headers: { Authorization: `Bearer ${readOnlyKey.api_key}` },
        body: JSON.stringify({ name: 'X' }),
      }),
    )
    assert.equal(tmplPostDenied.status, 403)

    // Read-only key CAN read extractions
    const extOk = await listExtractions(
      new NextRequest('http://localhost/api/v1/extractions', {
        headers: { Authorization: `Bearer ${readOnlyKey.api_key}` },
      }),
    )
    assert.equal(extOk.status, 200)

    // webhooks:read key can GET webhooks, but NOT POST or DELETE
    const whReadKey = await createApiKey('org_1', 'wh-read', ['webhooks:read'])
    const whGetOk = await listWebhooks(
      new NextRequest('http://localhost/api/v1/webhooks', {
        headers: { Authorization: `Bearer ${whReadKey.api_key}` },
      }),
    )
    assert.equal(whGetOk.status, 200)

    const whPostDenied = await createWebhook(
      new NextRequest('http://localhost/api/v1/webhooks', {
        method: 'POST',
        headers: { Authorization: `Bearer ${whReadKey.api_key}` },
        body: JSON.stringify({ url: 'https://hooks.example.com/new' }),
      }),
    )
    assert.equal(whPostDenied.status, 403)

    const whDelDenied2 = await deleteWebhook(
      new NextRequest('http://localhost/api/v1/webhooks/wh_org1', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${whReadKey.api_key}` },
      }),
      { params: Promise.resolve({ id: 'wh_org1' }) },
    )
    assert.equal(whDelDenied2.status, 403)

    // API keys cannot access /api/v1/api-keys* (session admin only)
    const keysDenied = await listKeys(
      new NextRequest('http://localhost/api/v1/api-keys', {
        headers: { Authorization: `Bearer ${defaultKey.api_key}` },
      }),
    )
    assert.equal(keysDenied.status, 403)

    // Cross-org webhook delete returns 404
    const crossWhDel = await deleteWebhook(
      new NextRequest('http://localhost/api/v1/webhooks/wh_org2', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${defaultKey.api_key}` },
      }),
      { params: Promise.resolve({ id: 'wh_org2' }) },
    )
    assert.equal(crossWhDel.status, 404)

    // Cross-org v1 extraction read/export/confirm returns 404
    await fakeDb.job.create({
      data: {
        id: 'job_v1_org2',
        organizationId: 'org_2',
        channel: 'b2b',
        mode: 'selected_fields',
        fileName: 'org2.pdf',
        fileSize: 50,
        mimeType: 'application/pdf',
        storageKey: 'job_v1_org2/org2.pdf',
        status: 'awaiting_selection',
        extractedJson: JSON.stringify({ secret: 'top-secret' }),
      },
    })
    assert.equal(
      (
        await getExtraction(
          new NextRequest('http://localhost/api/v1/extractions/job_v1_org2', {
            headers: { Authorization: `Bearer ${defaultKey.api_key}` },
          }),
          { params: Promise.resolve({ id: 'job_v1_org2' }) },
        )
      ).status,
      404,
    )
    assert.equal(
      (
        await exportExtraction(
          new NextRequest('http://localhost/api/v1/extractions/job_v1_org2/export?format=json', {
            headers: { Authorization: `Bearer ${defaultKey.api_key}` },
          }),
          { params: Promise.resolve({ id: 'job_v1_org2' }) },
        )
      ).status,
      404,
    )
    assert.equal(
      (
        await confirmExtractionFields(
          new NextRequest('http://localhost/api/v1/extractions/job_v1_org2/confirm-fields', {
            method: 'POST',
            headers: { Authorization: `Bearer ${defaultKey.api_key}` },
            body: JSON.stringify({ selected_fields: ['secret'] }),
          }),
          { params: Promise.resolve({ id: 'job_v1_org2' }) },
        )
      ).status,
      404,
    )
  })

  it('rejects revoked and expired API keys (401)', async () => {
    const k = await createApiKey('org_1', 'temp')
    await fakeDb.apiKey.update({ where: { id: k.id }, data: { status: 'revoked' } })
    const rRevoked = await listV1Templates(
      new NextRequest('http://localhost/api/v1/templates', {
        headers: { Authorization: `Bearer ${k.api_key}` },
      }),
    )
    assert.equal(rRevoked.status, 401)

    const kExp = await createApiKey('org_1', 'expired')
    await fakeDb.apiKey.update({
      where: { id: kExp.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    })
    const rExp = await listV1Templates(
      new NextRequest('http://localhost/api/v1/templates', {
        headers: { Authorization: `Bearer ${kExp.api_key}` },
      }),
    )
    assert.equal(rExp.status, 401)
  })

  it('enforces OrganizationMember.role (blocks member/api from admin mutations, allows admin)', async () => {
    for (const role of ['member', 'api']) {
      setActiveSession({
        user: { id: role === 'member' ? 'u_member' : 'u_api', organizationId: 'org_1', role },
      })

      assert.equal(
        (
          await createTemplate(
            new NextRequest('http://localhost/api/templates', {
              method: 'POST',
              body: JSON.stringify({ name: 'Blocked' }),
            }),
          )
        ).status,
        403,
      )

      assert.equal(
        (
          await patchTemplate(
            new NextRequest('http://localhost/api/templates/tmpl_draft', {
              method: 'PATCH',
              body: JSON.stringify({ name: 'Renamed' }),
            }),
            { params: Promise.resolve({ id: 'tmpl_draft' }) },
          )
        ).status,
        403,
      )

      assert.equal(
        (
          await publishTemplate(
            new NextRequest('http://localhost/api/templates/tmpl_draft/publish', { method: 'POST' }),
            { params: Promise.resolve({ id: 'tmpl_draft' }) },
          )
        ).status,
        403,
      )

      assert.equal(
        (
          await deleteTemplate(
            new NextRequest('http://localhost/api/templates/tmpl_draft', { method: 'DELETE' }),
            { params: Promise.resolve({ id: 'tmpl_draft' }) },
          )
        ).status,
        403,
      )

      assert.equal(
        (
          await listWebhooks(new NextRequest('http://localhost/api/v1/webhooks'))
        ).status,
        403,
      )

      assert.equal(
        (
          await createKey(
            new NextRequest('http://localhost/api/v1/api-keys', {
              method: 'POST',
              body: JSON.stringify({ name: 'illegal' }),
            }),
          )
        ).status,
        403,
      )

      assert.equal(
        (
          await revokeKey(
            new NextRequest('http://localhost/api/v1/api-keys/some_id', { method: 'DELETE' }),
            { params: Promise.resolve({ id: 'some_id' }) },
          )
        ).status,
        403,
      )

      // Member & api roles CAN still list templates and read usage
      assert.equal(
        (await listTemplates(new NextRequest('http://localhost/api/templates'))).status,
        200,
      )
      assert.equal(
        (await getUsage(new NextRequest('http://localhost/api/v1/usage'))).status,
        200,
      )
    }

    // Admin succeeds on key creation & template publish
    setActiveSession({
      user: { id: 'u_admin', organizationId: 'org_1', role: 'admin' },
    })
    const kRes = await createKey(
      new NextRequest('http://localhost/api/v1/api-keys', {
        method: 'POST',
        body: JSON.stringify({ name: 'admin-key' }),
      }),
    )
    assert.equal(kRes.status, 201)

    const pubRes = await publishTemplate(
      new NextRequest('http://localhost/api/templates/tmpl_draft/publish', { method: 'POST' }),
      { params: Promise.resolve({ id: 'tmpl_draft' }) },
    )
    assert.equal(pubRes.status, 200)
  })

  it('rejects unpublished draft templates on POST /api/v1/extractions (409) and allows after publish', async () => {
    const key = await createApiKey('org_1', 'extractor')

    const buildForm = (templateId: string) => {
      const form = new FormData()
      form.append('file', new Blob(['%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF\n'], { type: 'application/pdf' }), 'inv.pdf')
      form.append('template_id', templateId)
      return form
    }

    // Draft rejected on public v1 API
    const draftRes = await createExtraction(
      new NextRequest('http://localhost/api/v1/extractions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key.api_key}` },
        body: buildForm('tmpl_draft'),
      }),
    )
    assert.equal(draftRes.status, 409)
    assert.equal((await draftRes.json()).error.code, 'TEMPLATE_NOT_PUBLISHED')

    // Non-admin member cannot use draft on internal /api/jobs either
    setActiveSession({
      user: { id: 'u_member', organizationId: 'org_1', role: 'member' },
    })
    const uiDraftDenied = await createUiJob(
      new NextRequest('http://localhost/api/jobs', {
        method: 'POST',
        body: buildForm('tmpl_draft'),
      }),
    )
    assert.equal(uiDraftDenied.status, 409)

    // Published template succeeds on v1 API
    const pubRes = await createExtraction(
      new NextRequest('http://localhost/api/v1/extractions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key.api_key}` },
        body: buildForm('tmpl_pub'),
      }),
    )
    assert.equal(pubRes.status, 202)
  })
})
