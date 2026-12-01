import { NextRequest, NextResponse } from 'next/server'
import { purgeExpiredExtractions, sweepStuckJobs } from '@/backend/ops'

/** Cron / operator: stuck sweeper + retention purge. */
export async function POST(req: NextRequest) {
  const expected = process.env.INTERNAL_JOB_EVENT_SECRET || process.env.NEXTAUTH_SECRET
  const got = req.headers.get('x-internal-secret') || ''
  if (!expected || got !== expected) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Bad internal secret' } }, { status: 401 })
  }

  const body = await req.json().catch(() => ({}))
  const actions = Array.isArray(body.actions) ? body.actions : ['sweep', 'retention']
  const result: Record<string, unknown> = {}

  if (actions.includes('sweep')) {
    result.sweep = await sweepStuckJobs(
      typeof body.stuck_minutes === 'number' ? body.stuck_minutes : undefined,
    )
  }
  if (actions.includes('retention')) {
    result.retention = await purgeExpiredExtractions()
  }

  return NextResponse.json({ ok: true, ...result })
}

export async function GET(req: NextRequest) {
  // Allow GET with secret for simple cron: /api/internal/ops?secret=
  const expected = process.env.INTERNAL_JOB_EVENT_SECRET || process.env.NEXTAUTH_SECRET
  const got = req.nextUrl.searchParams.get('secret') || req.headers.get('x-internal-secret') || ''
  if (!expected || got !== expected) {
    return NextResponse.json({ error: { code: 'UNAUTHORIZED', message: 'Bad internal secret' } }, { status: 401 })
  }
  const sweep = await sweepStuckJobs()
  const retention = await purgeExpiredExtractions()
  return NextResponse.json({ ok: true, sweep, retention })
}
