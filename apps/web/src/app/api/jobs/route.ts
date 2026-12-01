import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { requireSession } from '@/backend/session'
import { assertAllowedFile, saveUpload } from '@/backend/storage'
import {
  assertAuthQuota,
  assertGuestQuota,
  bumpAuthQuota,
  bumpGuestQuota,
  getOrgQuotaSnapshot,
} from '@/backend/quota'

export async function GET() {
  const session = await requireSession()
  if (!session) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' } }, { status: 401 })
  }

  const jobs = await db.job.findMany({
    where: { organizationId: session.user.organizationId },
    orderBy: { createdAt: 'desc' },
    take: 30,
    select: {
      id: true,
      fileName: true,
      status: true,
      stage: true,
      pageCount: true,
      createdAt: true,
      completedAt: true,
      errorCode: true,
      llmModelUsed: true,
    },
  })

  const quota = await getOrgQuotaSnapshot(session.user.organizationId, session.user.id)
  return NextResponse.json({
    jobs,
    quota: {
      free_used: quota.free_used ?? 0,
      free_limit: quota.free_limit ?? 7,
      plan_code: quota.plan_code,
      mode: quota.mode,
      pages_remaining: quota.pages_remaining,
      checkout_required: quota.checkout_required,
    },
  })
}

export async function POST(req: NextRequest) {
  const session = await requireSession()

  try {
    let organizationId: string | undefined = session?.user?.organizationId
    let userId: string | undefined = session?.user?.id
    let guestSessionId: string | undefined

    if (session?.user?.id) {
      await assertAuthQuota(session.user.id, session.user.organizationId)
    } else {
      const guest = await assertGuestQuota()
      guestSessionId = guest.id
      let pool = await db.organization.findFirst({ where: { name: 'Guest Pool' } })
      if (!pool) {
        pool = await db.organization.create({ data: { name: 'Guest Pool', status: 'active' } })
      }
      organizationId = pool.id
    }

    const form = await req.formData()
    const file = form.get('file')
    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: { code: 'NO_FILE', message: 'No file uploaded' } }, { status: 400 })
    }

    const templateIdRaw = form.get('template_id')
    let templateId: string | null = null
    if (typeof templateIdRaw === 'string' && templateIdRaw.trim()) {
      const tmpl = await db.template.findFirst({
        where: {
          id: templateIdRaw.trim(),
          organizationId: organizationId!,
        },
      })
      if (!tmpl) {
        return NextResponse.json(
          { error: { code: 'TEMPLATE_NOT_FOUND', message: 'Template not found for this org' } },
          { status: 404 },
        )
      }
      templateId = tmpl.id
    }

    const mimeType = file.type || 'application/octet-stream'
    assertAllowedFile(mimeType, file.size)
    const buffer = Buffer.from(await file.arrayBuffer())

    const job = await db.job.create({
      data: {
        organizationId: organizationId!,
        userId: userId ?? null,
        guestSessionId: guestSessionId ?? null,
        templateId,
        channel: templateId ? 'b2b' : 'b2c',
        mode: 'selected_fields',
        fileName: file.name,
        fileSize: file.size,
        mimeType,
        storageKey: 'pending',
        status: 'queued',
        stage: 'queued',
      },
    })

    const storageKey = await saveUpload(job.id, file.name, buffer)
    await db.job.update({ where: { id: job.id }, data: { storageKey } })

    if (userId) await bumpAuthQuota(userId, organizationId)
    if (guestSessionId) await bumpGuestQuota(guestSessionId)

    const workerUrl = process.env.WORKER_URL ?? 'http://localhost:8000'
    fetch(`${workerUrl}/jobs/${job.id}/process`, { method: 'POST' }).catch(() => {})

    return NextResponse.json(
      { job_id: job.id, status: 'queued', status_url: `/api/jobs/${job.id}` },
      { status: 202 },
    )
  } catch (e) {
    const err = e as Error & { code?: string }
    const code = err.code ?? 'INTERNAL'
    const status =
      code === 'FILE_TOO_LARGE'
        ? 413
        : code === 'UNSUPPORTED_TYPE'
          ? 400
          : code === 'QUOTA_EXCEEDED' || code === 'GUEST_QUOTA_EXCEEDED'
            ? 402
            : 500
    return NextResponse.json(
      {
        error: {
          code,
          message: err.message ?? 'Upload failed',
          checkout: Boolean((err as Error & { checkout?: boolean }).checkout),
        },
      },
      { status },
    )
  }
}
