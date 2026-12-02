import NextAuth from 'next-auth'
import { NextRequest } from 'next/server'
import { authOptions } from '@/backend/auth'
import { buildIpDimension, enforceRateLimit } from '@/backend/rate-limit'

const handler = NextAuth(authOptions)

export async function GET(req: NextRequest, ctx: unknown) {
  return handler(req, ctx)
}

export async function POST(req: NextRequest, ctx: unknown) {
  const pathname = req.nextUrl.pathname.toLowerCase()
  const isLoginAttempt =
    pathname.includes('/callback/credentials') || pathname.includes('/signin')
  if (isLoginAttempt) {
    const rl = await enforceRateLimit({
      policy: 'auth_login',
      dimensions: [buildIpDimension(req.headers)],
    })
    if (!rl.ok) return rl.response
  }
  return handler(req, ctx)
}
