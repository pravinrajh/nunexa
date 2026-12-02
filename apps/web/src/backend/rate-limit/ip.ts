import { createHmac } from 'crypto'
import { isIP } from 'net'

export type HeaderBag =
  | Headers
  | Record<string, string | string[] | undefined>
  | undefined

function readHeader(bag: HeaderBag, name: string): string | null {
  if (!bag) return null
  if (typeof (bag as Headers).get === 'function') {
    return (bag as Headers).get(name)
  }
  const rec = bag as Record<string, string | string[] | undefined>
  const target = name.toLowerCase()
  for (const [k, v] of Object.entries(rec)) {
    if (k.toLowerCase() === target) {
      if (Array.isArray(v)) return v[0] ?? null
      return v ?? null
    }
  }
  return null
}

function normalizeIpCandidate(raw: string | null | undefined): string | null {
  if (!raw) return null
  let val = raw.trim()
  if (!val) return null
  // Handle "[::1]:1234" or "1.2.3.4:1234"
  if (val.startsWith('[')) {
    const end = val.indexOf(']')
    if (end > 0) val = val.slice(1, end)
  } else if (val.includes('.') && val.includes(':')) {
    const lastColon = val.lastIndexOf(':')
    const maybeHost = val.slice(0, lastColon)
    if (isIP(maybeHost) === 4) val = maybeHost
  }
  // Strip IPv6 zone index if present
  const pct = val.indexOf('%')
  if (pct > 0) val = val.slice(0, pct)
  return isIP(val) ? val : null
}

/**
 * Extract client IP strictly honoring trusted proxy configuration so attackers
 * cannot spoof X-Forwarded-For / X-Real-IP headers to bypass rate limits.
 *
 * Modes (`TRUSTED_PROXY_MODE`):
 * - `none` (default unless TRUSTED_PROXY_COUNT > 0): ignores forwarded headers; uses runtime direct IP or constant bucket.
 * - `netlify`: trusts only `x-nf-client-connection-ip`.
 * - `cloudflare`: trusts only `cf-connecting-ip`.
 * - `xff` (or `TRUSTED_PROXY_COUNT >= 1`): reads `X-Forwarded-For` from the RIGHT (`length - trustedProxyCount`).
 */
export function extractClientIp(
  headers: HeaderBag,
  directIp?: string | null,
): string {
  const mode = (process.env.TRUSTED_PROXY_MODE || '').trim().toLowerCase()
  const countRaw = Number(process.env.TRUSTED_PROXY_COUNT || 0)
  const trustedCount = Number.isFinite(countRaw) && countRaw > 0 ? Math.floor(countRaw) : 0

  if (mode === 'netlify') {
    const nf = normalizeIpCandidate(readHeader(headers, 'x-nf-client-connection-ip'))
    if (nf) return nf
  } else if (mode === 'cloudflare') {
    const cf = normalizeIpCandidate(readHeader(headers, 'cf-connecting-ip'))
    if (cf) return cf
  }

  if (mode === 'xff' || trustedCount > 0) {
    const effectiveHops = Math.max(1, trustedCount)
    const xff = readHeader(headers, 'x-forwarded-for')
    if (xff) {
      const parts = xff
        .split(',')
        .map((p) => normalizeIpCandidate(p))
        .filter((ip): ip is string => Boolean(ip))
      if (parts.length > 0) {
        const idx = Math.max(0, parts.length - effectiveHops)
        return parts[idx]!
      }
    }
    if (mode === 'xff') {
      const realIp = normalizeIpCandidate(readHeader(headers, 'x-real-ip'))
      if (realIp) return realIp
    }
  }

  const normalizedDirect = normalizeIpCandidate(directIp)
  if (normalizedDirect) return normalizedDirect
  return 'untrusted-proxy'
}

/**
 * Derive a non-reversible rate-limit identifier so raw emails, IPs, cookies,
 * or tokens never appear inside Redis keys or application logs.
 */
export function hashRateLimitIdentifier(raw: string): string {
  const salt =
    process.env.RATE_LIMIT_KEY_SALT ||
    process.env.INTERNAL_JOB_EVENT_SECRET ||
    process.env.NEXTAUTH_SECRET ||
    'nunexa-rl-default-salt'
  return createHmac('sha256', salt).update(raw, 'utf8').digest('hex').slice(0, 24)
}
