/** Pure helpers for PLATFORM_ADMIN_EMAILS (safe to unit-test without NextAuth). */

export function platformAdminEmails(): Set<string> {
  const raw = process.env.PLATFORM_ADMIN_EMAILS || ''
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  )
}

export function isPlatformAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false
  return platformAdminEmails().has(email.trim().toLowerCase())
}
