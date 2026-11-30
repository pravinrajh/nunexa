import { getServerSession } from 'next-auth'
import { authOptions } from '@/backend/auth'

export async function requireSession() {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id || !session.user.organizationId) {
    return null
  }
  return session
}
