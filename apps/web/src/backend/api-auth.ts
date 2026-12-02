import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { parseApiKeyHeader, timingSafeHashMatch } from '@/backend/api-keys'
import {
  buildIpDimension,
  enforceRateLimit,
  type RateLimitPolicyName,
} from '@/backend/rate-limit'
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
      role: string
      scopes: Set<string>
    }

export type ScopeRequirement = string | string[] | { anyOf: string[] }

const ADMIN_SESSION_SCOPES = new Set([
  'extract:write',
  'extract:read',
  'templates:read',
  'templates:write',
  'webhooks:write',
  'webhooks:read',
  'usage:read',
  'keys:write',
  'keys:read',
  'billing:write',
  'workflows:read',
  'workflows:write',
  'metrics:read',
  'org:members',
  'org:settings',
])

const MEMBER_SESSION_SCOPES = new Set([
  'extract:write',
  'extract:read',
  'templates:read',
  'usage:read',
  'workflows:read',
  'workflows:write',
])

const API_ROLE_SESSION_SCOPES = new Set([
  'extract:write',
  'extract:read',
  'templates:read',
  'usage:read',
  'workflows:read',
  'workflows:write',
])

const VIEWER_SESSION_SCOPES = new Set([
  'extract:read',
  'templates:read',
  'usage:read',
  'workflows:read',
])

export function scopesForSessionRole(role: string | null | undefined): Set<string> {
  const normalized = (role || 'member').toLowerCase()
  if (normalized === 'admin' || normalized === 'owner') return new Set(ADMIN_SESSION_SCOPES)
  if (normalized === 'api' || normalized === 'developer') return new Set(API_ROLE_SESSION_SCOPES)
  if (normalized === 'viewer') return new Set(VIEWER_SESSION_SCOPES)
  return new Set(MEMBER_SESSION_SCOPES)
}

function checkScopes(scopes: Set<string>, needed?: ScopeRequirement): string | null {
  if (!needed) return null
  if (typeof needed === 'string') {
    return scopes.has(needed) ? null : `Missing scope: ${needed}`
  }
  if (Array.isArray(needed)) {
    for (const s of needed) {
      if (!scopes.has(s)) return `Missing scope: ${s}`
    }
    return null
  }
  if ('anyOf' in needed) {
    const ok = needed.anyOf.some((s) => scopes.has(s))
    return ok ? null : `Missing one of scopes: ${needed.anyOf.join(', ')}`
  }
  return null
}

function defaultPolicyForRequest(req: NextRequest): RateLimitPolicyName {
  return req.method === 'GET' || req.method === 'HEAD' ? 'v1_read' : 'v1_mutation'
}

export async function requireApiAuth(
  req: NextRequest,
  needed?: ScopeRequirement,
  opts?: { rateLimitPolicy?: RateLimitPolicyName },
): Promise<{ auth: ApiAuth } | { error: NextResponse }> {
  const policy = opts?.rateLimitPolicy ?? defaultPolicyForRequest(req)
  const rawAuth = req.headers.get('authorization')

  if (rawAuth) {
    const parsed = parseApiKeyHeader(rawAuth)
    if (!parsed) {
      const rlBad = await enforceRateLimit({
        policy: 'v1_mutation',
        dimensions: [buildIpDimension(req.headers)],
      })
      if (!rlBad.ok) return { error: rlBad.response }

      return {
        error: NextResponse.json(
          { error: { code: 'UNAUTHORIZED', message: 'Invalid Authorization header format' } },
          { status: 401 },
        ),
      }
    }

    const candidates = await db.apiKey.findMany({
      where: { keyPrefix: parsed.prefix },
      orderBy: { createdAt: 'desc' },
    })

    const matched = candidates.find((c) => timingSafeHashMatch(c.secretHash, parsed.secret))
    if (!matched || matched.status !== 'active') {
      const rlBad = await enforceRateLimit({
        policy: 'v1_mutation',
        dimensions: [buildIpDimension(req.headers)],
      })
      if (!rlBad.ok) return { error: rlBad.response }

      return {
        error: NextResponse.json(
          { error: { code: 'UNAUTHORIZED', message: 'Invalid or revoked API key' } },
          { status: 401 },
        ),
      }
    }
    if (matched.expiresAt && matched.expiresAt.getTime() < Date.now()) {
      return {
        error: NextResponse.json(
          { error: { code: 'UNAUTHORIZED', message: 'API key expired' } },
          { status: 401 },
        ),
      }
    }

    const rl = await enforceRateLimit({
      policy,
      dimensions: [
        { scope: 'key', value: matched.id },
        {
          scope: 'org',
          value: matched.organizationId,
          policy: policy === 'v1_extract_write' ? 'v1_extract_org' : policy,
        },
      ],
    })
    if (!rl.ok) {
      return { error: rl.response }
    }

    void db.apiKey.update({ where: { id: matched.id }, data: { lastUsedAt: new Date() } }).catch(() => {})

    const scopes = new Set(matched.scopes.split(',').map((s) => s.trim()).filter(Boolean))
    const missing = checkScopes(scopes, needed)
    if (missing) {
      return {
        error: NextResponse.json(
          { error: { code: 'FORBIDDEN', message: missing } },
          { status: 403 },
        ),
      }
    }

    return {
      auth: {
        kind: 'api_key',
        organizationId: matched.organizationId,
        apiKeyId: matched.id,
        scopes,
      },
    }
  }

  // Session fallback for authenticated UI users calling /api/v1/* (least privilege via OrganizationMember.role)
  const session = await requireSession()
  if (session?.user?.organizationId && session.user.id) {
    const rl = await enforceRateLimit({
      policy,
      dimensions: [
        { scope: 'user', value: session.user.id },
        {
          scope: 'org',
          value: session.user.organizationId,
          policy: policy === 'v1_extract_write' ? 'v1_extract_org' : policy,
        },
      ],
    })
    if (!rl.ok) {
      return { error: rl.response }
    }

    const role = (session.user.role || 'member').toLowerCase()
    const scopes = scopesForSessionRole(role)
    const missing = checkScopes(scopes, needed)
    if (missing) {
      return {
        error: NextResponse.json(
          { error: { code: 'FORBIDDEN', message: missing } },
          { status: 403 },
        ),
      }
    }

    return {
      auth: {
        kind: 'session',
        organizationId: session.user.organizationId,
        userId: session.user.id,
        role,
        scopes,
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
