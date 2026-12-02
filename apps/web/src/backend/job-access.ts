import { NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { requireSession } from '@/backend/session'
import { getGuestSessionFromCookie } from '@/backend/quota'

export type AuthorizedJobContext =
  | {
      kind: 'org'
      organizationId: string
      userId: string
      role: string
    }
  | {
      kind: 'guest'
      guestSessionId: string
    }

export type RequireAuthorizedJobResult =
  | {
      job: NonNullable<Awaited<ReturnType<typeof db.job.findFirst>>>
      actor: AuthorizedJobContext
    }
  | { error: NextResponse }

/**
 * Resolve a Job by ID strictly scoped to either:
 * 1) the authenticated user's active organizationId, OR
 * 2) the caller's verified nunexa_guest cookie GuestSession.
 * Never falls back to an unscoped `{ where: { id } }` lookup.
 */
export async function requireAuthorizedJob(jobId: string): Promise<RequireAuthorizedJobResult> {
  const session = await requireSession()

  if (session?.user?.organizationId) {
    const job = await db.job.findFirst({
      where: {
        id: jobId,
        organizationId: session.user.organizationId,
        guestSessionId: null,
      },
    })
    if (!job) {
      return {
        error: NextResponse.json(
          { error: { code: 'JOB_NOT_FOUND', message: 'Job not found' } },
          { status: 404 },
        ),
      }
    }
    return {
      job,
      actor: {
        kind: 'org' as const,
        organizationId: session.user.organizationId,
        userId: session.user.id,
        role: session.user.role || 'member',
      },
    }
  }

  const guest = await getGuestSessionFromCookie()
  if (!guest) {
    return {
      error: NextResponse.json(
        { error: { code: 'UNAUTHORIZED', message: 'Sign in or active guest session required' } },
        { status: 401 },
      ),
    }
  }

  const job = await db.job.findFirst({
    where: {
      id: jobId,
      guestSessionId: guest.id,
      userId: null,
    },
  })
  if (!job) {
    return {
      error: NextResponse.json(
        { error: { code: 'JOB_NOT_FOUND', message: 'Job not found' } },
        { status: 404 },
      ),
    }
  }

  return {
    job,
    actor: {
      kind: 'guest' as const,
      guestSessionId: guest.id,
    },
  }
}
