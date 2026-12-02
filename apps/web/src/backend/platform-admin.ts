/**
 * Platform-level admin (Nunexa ops) — separate from OrganizationMember.role.
 * Never treat org "admin" as platform admin.
 */
import { requireSession } from '@/backend/session'
import { apiErrorResponse } from '@/backend/http'
import type { NextResponse } from 'next/server'
import { isPlatformAdminEmail } from '@/backend/platform-admin-emails'

export { isPlatformAdminEmail, platformAdminEmails } from '@/backend/platform-admin-emails'

/** Session must be signed in AND email must be on PLATFORM_ADMIN_EMAILS. */
export async function requirePlatformAdmin(): Promise<
  | { ok: true; userId: string; email: string }
  | { ok: false; error: NextResponse }
> {
  const session = await requireSession()
  const requestId = `plat_${Date.now().toString(36)}`
  if (!session?.user?.id || !session.user.email) {
    return {
      ok: false,
      error: apiErrorResponse({
        code: 'UNAUTHORIZED',
        message: 'Sign in required',
        status: 401,
        requestId,
      }),
    }
  }
  if (!isPlatformAdminEmail(session.user.email)) {
    return {
      ok: false,
      error: apiErrorResponse({
        code: 'FORBIDDEN',
        message: 'Platform administrator access required',
        status: 403,
        requestId,
      }),
    }
  }
  return { ok: true, userId: session.user.id, email: session.user.email }
}
