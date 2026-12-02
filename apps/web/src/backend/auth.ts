import type { NextAuthOptions } from 'next-auth'
import CredentialsProvider from 'next-auth/providers/credentials'
import bcrypt from 'bcryptjs'
import { db } from '@/backend/db'
import { buildIpDimension, enforceRateLimit } from '@/backend/rate-limit'

export const authOptions: NextAuthOptions = {
  session: { strategy: 'jwt' },
  pages: {
    signIn: '/',
  },
  secret: process.env.NEXTAUTH_SECRET,
  providers: [
    CredentialsProvider({
      name: 'Credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials, req) {
        if (!credentials?.email || !credentials?.password) return null
        const normalizedEmail = credentials.email.toLowerCase().trim()
        const headers = req?.headers as Record<string, string | string[] | undefined> | undefined

        const rl = await enforceRateLimit({
          policy: 'auth_login_account',
          dimensions: [
            ...(headers ? [buildIpDimension(headers)] : []),
            { scope: 'account', value: normalizedEmail, policy: 'auth_login_account' },
          ],
        })
        if (!rl.ok) {
          return null
        }

        const user = await db.user.findUnique({
          where: { email: normalizedEmail },
        })
        if (!user || user.status !== 'active') return null
        const ok = await bcrypt.compare(credentials.password, user.passwordHash)
        if (!ok) return null
        return {
          id: user.id,
          email: user.email,
          name: user.name ?? undefined,
        }
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.userId = user.id
      }
      return token
    },
    async session({ session, token }) {
      if (session.user && token.userId) {
        session.user.id = token.userId as string
        const memberships = await db.organizationMember.findMany({
          where: { userId: token.userId as string },
          orderBy: { createdAt: 'asc' },
          include: { organization: true },
        })
        const activeMemberships = memberships.filter(
          (m) => (m.organization as { status?: string } | null)?.status === 'active',
        )
        let preferredOrgId: string | null = null
        try {
          const { cookies } = await import('next/headers')
          const jar = await cookies()
          preferredOrgId = jar.get('nunexa_active_org')?.value ?? null
        } catch {
          preferredOrgId = null
        }
        const membership =
          (preferredOrgId
            ? activeMemberships.find((m) => m.organizationId === preferredOrgId)
            : null) || activeMemberships[0]
        if (membership) {
          session.user.organizationId = membership.organizationId
          session.user.role = membership.role
          session.user.organizationName = (membership.organization as { name: string }).name
        }
      }
      return session
    },
  },
}
