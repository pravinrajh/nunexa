import { createHash, randomBytes, timingSafeEqual } from 'crypto'
import { db } from '@/backend/db'

const PREFIX_LEN = 8

export const ALLOWED_API_KEY_SCOPES = [
  'extract:write',
  'extract:read',
  'templates:read',
  'templates:write',
  'webhooks:read',
  'webhooks:write',
  'usage:read',
  'workflows:read',
  'workflows:write',
  'metrics:read',
] as const

export const DEFAULT_API_KEY_SCOPES: string[] = [
  'extract:write',
  'extract:read',
  'templates:read',
  'templates:write',
  'webhooks:read',
  'webhooks:write',
  'usage:read',
  'workflows:read',
  'workflows:write',
]

export function hashApiSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex')
}

export function timingSafeHashMatch(storedHex: string, candidateSecret: string): boolean {
  if (!storedHex || !candidateSecret) return false
  const cleanStored = storedHex.trim()
  if (!/^[0-9a-f]{64}$/i.test(cleanStored)) return false
  const candidateHex = hashApiSecret(candidateSecret)
  try {
    return timingSafeEqual(
      Buffer.from(cleanStored, 'hex'),
      Buffer.from(candidateHex, 'hex'),
    )
  } catch {
    return false
  }
}

/** Format: nx_live_<prefix>_<secret> — secret shown once. */
export function generateApiKeyMaterial() {
  const prefix = randomBytes(PREFIX_LEN / 2).toString('hex') // 8 hex chars
  const secret = randomBytes(24).toString('base64url')
  const fullKey = `nx_live_${prefix}_${secret}`
  return { prefix, secret, fullKey, secretHash: hashApiSecret(secret) }
}

export function parseApiKeyHeader(raw: string | null): { prefix: string; secret: string } | null {
  if (!raw) return null
  const m = raw.trim().match(/^Bearer\s+(.+)$/i)
  const token = (m ? m[1] : raw).trim()
  const parts = token.split('_')
  // nx_live_<prefix>_<secret>
  if (parts.length < 4 || parts[0] !== 'nx' || parts[1] !== 'live') return null
  const prefix = parts[2]
  const secret = parts.slice(3).join('_')
  if (!prefix || !secret) return null
  return { prefix, secret }
}

export function resolveApiKeyScopes(requested?: unknown): string[] {
  if (!Array.isArray(requested) || requested.length === 0) {
    return [...DEFAULT_API_KEY_SCOPES]
  }
  const allowed = new Set<string>(ALLOWED_API_KEY_SCOPES)
  const valid = requested
    .map((s) => String(s).trim())
    .filter((s) => allowed.has(s))
  if (valid.length === 0) {
    throw Object.assign(new Error('No valid API key scopes specified'), { code: 'VALIDATION' })
  }
  return Array.from(new Set(valid))
}

export async function createApiKey(
  organizationId: string,
  name?: string,
  requestedScopes?: unknown,
) {
  const scopes = resolveApiKeyScopes(requestedScopes)
  const mat = generateApiKeyMaterial()
  const row = await db.apiKey.create({
    data: {
      organizationId,
      keyPrefix: mat.prefix,
      secretHash: mat.secretHash,
      name: name?.trim() || null,
      status: 'active',
      scopes: scopes.join(','),
    },
  })
  return {
    id: row.id,
    name: row.name,
    key_prefix: row.keyPrefix,
    scopes: row.scopes.split(',').filter(Boolean),
    status: row.status,
    created_at: row.createdAt,
    /** Only returned on create */
    api_key: mat.fullKey,
  }
}

export function serializeApiKey(row: {
  id: string
  keyPrefix: string
  name: string | null
  scopes: string
  status: string
  lastUsedAt: Date | null
  createdAt: Date
  expiresAt: Date | null
}) {
  return {
    id: row.id,
    name: row.name,
    key_prefix: row.keyPrefix,
    key_hint: `nx_live_${row.keyPrefix}_…`,
    scopes: row.scopes.split(',').filter(Boolean),
    status: row.status,
    last_used_at: row.lastUsedAt,
    expires_at: row.expiresAt,
    created_at: row.createdAt,
  }
}
