import { createHash, randomBytes } from 'crypto'
import { db } from '@/backend/db'

const PREFIX_LEN = 8

export function hashApiSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex')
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
  // nx_live_<prefix>_<secret> — secret may contain underscores if we used base64url (no _)
  if (parts.length < 4 || parts[0] !== 'nx' || parts[1] !== 'live') return null
  const prefix = parts[2]
  const secret = parts.slice(3).join('_')
  if (!prefix || !secret) return null
  return { prefix, secret }
}

export async function createApiKey(organizationId: string, name?: string) {
  const mat = generateApiKeyMaterial()
  const row = await db.apiKey.create({
    data: {
      organizationId,
      keyPrefix: mat.prefix,
      secretHash: mat.secretHash,
      name: name?.trim() || null,
      status: 'active',
      scopes: 'extract:write,extract:read,templates:read,templates:write,webhooks:write,usage:read',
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
