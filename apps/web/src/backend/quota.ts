import { cookies } from 'next/headers'
import { createHash, randomUUID } from 'crypto'
import { db } from '@/backend/db'

const FREE_LIFETIME = 7
const GUEST_MAX = 1
const COOKIE = 'nunexa_guest'

export async function assertAuthQuota(userId: string) {
  const user = await db.user.findUnique({ where: { id: userId } })
  if (!user) throw Object.assign(new Error('User not found'), { code: 'UNAUTHORIZED' })
  if (user.freeJobsUsed >= FREE_LIFETIME) {
    throw Object.assign(
      new Error(`Free plan allows ${FREE_LIFETIME} extractions per account. Upgrade to continue.`),
      { code: 'QUOTA_EXCEEDED' },
    )
  }
  return user
}

export async function bumpAuthQuota(userId: string) {
  await db.user.update({
    where: { id: userId },
    data: { freeJobsUsed: { increment: 1 } },
  })
}

export async function assertGuestQuota() {
  const jar = await cookies()
  let token = jar.get(COOKIE)?.value
  if (!token) {
    token = randomUUID()
    jar.set(COOKIE, token, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 60 * 60 * 24 * 365 })
  }
  const fingerprint = createHash('sha256').update(token).digest('hex').slice(0, 32)
  let guest = await db.guestSession.findUnique({ where: { deviceFingerprint: fingerprint } })
  if (!guest) {
    guest = await db.guestSession.create({
      data: { deviceFingerprint: fingerprint, usedJobs: 0 },
    })
  }
  if (guest.usedJobs >= GUEST_MAX) {
    throw Object.assign(
      new Error('Guest limit is 1 free extraction. Sign up for 7 lifetime free jobs.'),
      { code: 'GUEST_QUOTA_EXCEEDED' },
    )
  }
  return guest
}

export async function bumpGuestQuota(guestId: string) {
  await db.guestSession.update({
    where: { id: guestId },
    data: { usedJobs: { increment: 1 }, lastSeenAt: new Date() },
  })
}

export { FREE_LIFETIME, GUEST_MAX }
