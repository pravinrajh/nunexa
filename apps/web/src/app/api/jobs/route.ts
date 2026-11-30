import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { requireSession } from '@/backend/session'
import { assertAllowedFile, saveUpload } from '@/backend/storage'

export async function GET() {
  const session = await requireSession()
  if (!session) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' } }, { status: 401 })
  }

  const jobs = await db.job.findMany({
    where: { organizationId: session.user.organizationId },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: {
      id: true,
      fileName: true,
      status: true,
      stage: true,
      pageCount: true,
      createdAt: true,
      completedAt: true,
      errorCode: true,
    },
  })
  return NextResponse.json({ jobs })
}

export async function POST(req: NextRequest) {
  const session = await requireSession()
  if (!session) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Sign in required' } }, { status: 401 })
  }

  try {
    const form = await req.formData()
    const file = form.get('file')
    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: { code: 'NO_FILE', message: 'No file uploaded' } }, { status: 400 })
    }

    const mimeType = file.type || 'application/octet-stream'
    assertAllowedFile(mimeType, file.size)

    const buffer = Buffer.from(await file.arrayBuffer())

    const job = await db.job.create({
      data: {
        organizationId: session.user.organizationId!,
        userId: session.user.id,
        channel: 'b2c',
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
    await db.job.update({
      where: { id: job.id },
      data: { storageKey },
    })

    // Kick worker (best-effort; worker also polls)
    const workerUrl = process.env.WORKER_URL ?? 'http://localhost:8000'
    fetch(`${workerUrl}/jobs/${job.id}/process`, { method: 'POST' }).catch(() => {})

    return NextResponse.json(
      {
        job_id: job.id,
        status: 'queued',
        status_url: `/api/jobs/${job.id}`,
      },
      { status: 202 },
    )
  } catch (e) {
    const err = e as Error & { code?: string }
    const code = err.code ?? 'INTERNAL'
    const status = code === 'FILE_TOO_LARGE' ? 413 : code === 'UNSUPPORTED_TYPE' ? 400 : 500
    return NextResponse.json(
      { error: { code, message: err.message ?? 'Upload failed' } },
      { status },
    )
  }
}
