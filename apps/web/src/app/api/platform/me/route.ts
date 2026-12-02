import { NextResponse } from 'next/server'
import { getOrCreateRequestId, withRequestIdHeader } from '@/backend/http'
import { isPlatformAdminEmail } from '@/backend/platform-admin'
import { requireSession } from '@/backend/session'

/** Soft probe so the SPA can show an Admin link without exposing the allowlist. */
export async function GET(req: Request) {
  const requestId = getOrCreateRequestId(req)
  const session = await requireSession()
  if (!session?.user?.email) {
    return withRequestIdHeader(
      NextResponse.json({ is_platform_admin: false }),
      requestId,
    )
  }
  return withRequestIdHeader(
    NextResponse.json({ is_platform_admin: isPlatformAdminEmail(session.user.email) }),
    requestId,
  )
}
