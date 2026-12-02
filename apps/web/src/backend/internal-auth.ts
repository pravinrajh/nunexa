import { createHash, timingSafeEqual } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { logger } from '@/backend/logger'

export function getInternalSecret(): string | null {
  const val =
    process.env.INTERNAL_JOB_EVENT_SECRET || process.env.INTERNAL_SERVICE_SECRET
  if (!val) return null
  const trimmed = val.trim()
  return trimmed.length > 0 ? trimmed : null
}

export function timingSafeSecretMatch(expected: string, provided: string): boolean {
  if (!expected || !provided) return false
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest()
  const providedDigest = createHash('sha256').update(provided, 'utf8').digest()
  return timingSafeEqual(expectedDigest, providedDigest)
}

/**
 * Authenticates internal web <-> worker and ops cron calls via X-Internal-Secret header only.
 * Rejects URL query-parameter secrets and never falls back to NEXTAUTH_SECRET.
 */
export function requireInternalAuth(req: NextRequest): NextResponse | null {
  if (req.nextUrl.searchParams.has('secret')) {
    return NextResponse.json(
      {
        error: {
          code: 'QUERY_SECRET_DISALLOWED',
          message: 'Internal secret must be sent via X-Internal-Secret header, not URL query parameters',
        },
      },
      { status: 400 },
    )
  }

  const expected = getInternalSecret()
  if (!expected) {
    return NextResponse.json(
      {
        error: {
          code: 'INTERNAL_AUTH_NOT_CONFIGURED',
          message: 'INTERNAL_JOB_EVENT_SECRET is not configured',
        },
      },
      { status: 503 },
    )
  }

  const provided = req.headers.get('x-internal-secret') || ''
  if (!timingSafeSecretMatch(expected, provided)) {
    return NextResponse.json(
      { error: { code: 'UNAUTHORIZED', message: 'Invalid or missing internal secret' } },
      { status: 401 },
    )
  }

  return null
}

/**
 * Best-effort authenticated push trigger from Next.js web routes to FastAPI worker.
 * Worker also runs a Postgres SKIP LOCKED poll loop as fallback if push is unavailable.
 */
export function triggerWorkerJob(jobId: string, requestId?: string): void {
  const workerUrl = (process.env.WORKER_URL ?? 'http://localhost:8000').replace(/\/+$/, '')
  const secret = getInternalSecret()
  if (!secret) {
    logger.warn('internal_secret_missing_poll_fallback', {
      job_id: jobId,
      request_id: requestId,
      error_category: 'configuration',
    })
    return
  }

  const url = `${workerUrl}/jobs/${encodeURIComponent(jobId)}/process`
  const headers: Record<string, string> = { 'X-Internal-Secret': secret }
  if (requestId) {
    headers['X-Request-Id'] = requestId
  }

  fetch(url, {
    method: 'POST',
    headers,
  }).catch((err: unknown) => {
    logger.warn('worker_trigger_failed', {
      job_id: jobId,
      request_id: requestId,
      error_category: 'worker_dispatch',
      error: err,
    })
  })
}
