import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { hashApiSecret, parseApiKeyHeader } from '@/backend/api-keys'
import { checkRateLimit } from '@/backend/rate-limit'
import { requireSession } from '@/backend/session'

export type ApiAuth =
  | {
      kind: 'api_key'
      organizationId: string
      apiKeyId: string
      scopes: Set<string>
    }
  | {
      kind: 'session'
      organizationId: string
      userId: string
      scopes: Set<string>
    }

const SESSION_SCOPES = new Set([
  'extract:write',
  'extract:read',
  'templates:read',
  'templates:write',
  'webhooks:write',
  'webhooks:read',
  'usage:read',
  'keys:write',
  'keys:read',
])

export async function requireApiAuth(
  req: NextRequest,
  needed?: string | string[],
): Promise<{ auth: ApiAuth } | { error: NextResponse }> {
  const neededList = needed == null ? [] : Array.isArray(needed) ? needed : [needed]

  const parsed = parseApiKeyHeader(req.headers.get('authorization'))
  if (parsed) {
    const row = await db.apiKey.findFirst({
      where: { keyPrefix: parsed.prefix },
      orderBy: { createdAt: 'desc' },
    })
    if (!row || row.status !== 'active') {
      return {
        error: NextResponse.json(
          { error: { code: 'UNAUTHORIZED', message: 'Invalid or revoked API key' } },
          { status: 401 },
        ),
      }
    }
    if (row.expiresAt && row.expiresAt.getTime() < Date.now()) {
      return {
        error: NextResponse.json(
          { error: { code: 'UNAUTHORIZED', message: 'API key expired' } },
          { status: 401 },
        ),
      }
    }
    if (row.secretHash !== hashApiSecret(parsed.secret)) {
      return {
        error: NextResponse.json(
          { error: { code: 'UNAUTHORIZED', message: 'Invalid or revoked API key' } },
          { status: 401 },
        ),
      }
    }

    const rl = checkRateLimit(`key:${row.id}`)
    if (!rl.ok) {
      return {
        error: NextResponse.json(
          { error: { code: 'RATE_LIMITED', message: 'Rate limit exceeded (60/min)' } },
          { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
        ),
      }
    }

    void db.apiKey.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => {})

    const scopes = new Set(row.scopes.split(',').map((s) => s.trim()).filter(Boolean))
    for (const s of neededList) {
      if (!scopes.has(s)) {
        return {
          error: NextResponse.json(
            { error: { code: 'FORBIDDEN', message: `Missing scope: ${s}` } },
            { status: 403 },
          ),
        }
      }
    }

    return {
      auth: {
        kind: 'api_key',
        organizationId: row.organizationId,
        apiKeyId: row.id,
        scopes,
      },
    }
  }

  // Session fallback for Settings UI calling /api/v1/*
  const session = await requireSession()
  if (session?.user?.organizationId && session.user.id) {
    const rl = checkRateLimit(`user:${session.user.id}`)
    if (!rl.ok) {
      return {
        error: NextResponse.json(
          { error: { code: 'RATE_LIMITED', message: 'Rate limit exceeded (60/min)' } },
          { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
        ),
      }
    }
    for (const s of neededList) {
      if (!SESSION_SCOPES.has(s)) {
        return {
          error: NextResponse.json(
            { error: { code: 'FORBIDDEN', message: `Missing scope: ${s}` } },
            { status: 403 },
          ),
        }
      }
    }
    return {
      auth: {
        kind: 'session',
        organizationId: session.user.organizationId,
        userId: session.user.id,
        scopes: SESSION_SCOPES,
      },
    }
  }

  return {
    error: NextResponse.json(
      { error: { code: 'UNAUTHORIZED', message: 'Bearer API key or sign-in required' } },
      { status: 401 },
    ),
  }
}

export function jsonError(code: string, message: string, status: number) {
  return NextResponse.json({ error: { code, message } }, { status })
}
