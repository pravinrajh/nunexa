import dns from 'dns'
import http from 'http'
import https from 'https'
import net from 'net'

export class SsrfBlockedError extends Error {
  code: string
  constructor(message: string, code = 'SSRF_BLOCKED') {
    super(message)
    this.name = 'SsrfBlockedError'
    this.code = code
  }
}

export interface DnsAddress {
  address: string
  family: number
}

export type HostResolver = (hostname: string) => Promise<DnsAddress[]>

export function isLocalWebhookBypassAllowed(): boolean {
  return process.env.NODE_ENV !== 'production' && process.env.ALLOW_LOCAL_WEBHOOKS === 'true'
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  '169.254.169.254',
  '100.100.100.200',
  'fd00:ec2::254',
])

const BLOCKED_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.localdomain',
  '.home.arpa',
]

function parseIPv4Bytes(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  const out: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const n = Number(part)
    if (n < 0 || n > 255) return null
    out.push(n)
  }
  return [out[0], out[1], out[2], out[3]]
}

export function isDisallowedIPv4(ip: string): boolean {
  const bytes = parseIPv4Bytes(ip)
  if (!bytes) return true
  const [a, b, c] = bytes

  // 0.0.0.0/8 ("this" network)
  if (a === 0) return true
  // 10.0.0.0/8 (RFC1918 private)
  if (a === 10) return true
  // 100.64.0.0/10 (CGNAT / shared address space; incl. Alibaba 100.100.100.200)
  if (a === 100 && b >= 64 && b <= 127) return true
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true
  // 169.254.0.0/16 (link-local & AWS/GCP/Azure IMDS 169.254.169.254)
  if (a === 169 && b === 254) return true
  // 172.16.0.0/12 (RFC1918 private)
  if (a === 172 && b >= 16 && b <= 31) return true
  // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0 && c === 0) return true
  // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 0 && c === 2) return true
  // 192.88.99.0/24 (deprecated 6to4 relay anycast)
  if (a === 192 && b === 88 && c === 99) return true
  // 192.168.0.0/16 (RFC1918 private)
  if (a === 192 && b === 168) return true
  // 198.18.0.0/15 (benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true
  // 198.51.100.0/24 (TEST-NET-2)
  if (a === 198 && b === 51 && c === 100) return true
  // 203.0.113.0/24 (TEST-NET-3)
  if (a === 203 && b === 0 && c === 113) return true
  // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved / broadcast)
  if (a >= 224) return true

  return false
}

function parseIPv6Hextets(rawIp: string): number[] | null {
  const withoutZone = rawIp.split('%')[0].toLowerCase()
  if (!withoutZone) return null

  const dblIdx = withoutZone.indexOf('::')
  if (dblIdx !== -1 && withoutZone.indexOf('::', dblIdx + 2) !== -1) {
    return null
  }

  const expandPart = (part: string): number[] | null => {
    if (!part) return []
    const tokens = part.split(':')
    const hextets: number[] = []
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null
        const v4 = parseIPv4Bytes(tok)
        if (!v4) return null
        hextets.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3])
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null
        hextets.push(parseInt(tok, 16))
      }
    }
    return hextets
  }

  if (dblIdx === -1) {
    const all = expandPart(withoutZone)
    return all && all.length === 8 ? all : null
  }

  const left = expandPart(withoutZone.slice(0, dblIdx))
  const right = expandPart(withoutZone.slice(dblIdx + 2))
  if (!left || !right) return null
  const missing = 8 - (left.length + right.length)
  if (missing < 1) return null
  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

function hextetsToIPv4(hHi: number, hLo: number): string {
  return `${(hHi >> 8) & 0xff}.${hHi & 0xff}.${(hLo >> 8) & 0xff}.${hLo & 0xff}`
}

export function isDisallowedIPv6(ip: string): boolean {
  const h = parseIPv6Hextets(ip)
  if (!h) return true

  const allZeroPrefix6 = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0

  // ::/128 (unspecified) and ::1/128 (loopback)
  if (allZeroPrefix6 && h[5] === 0 && h[6] === 0 && (h[7] === 0 || h[7] === 1)) {
    return true
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6) and ::/96 (deprecated IPv4-compatible)
  if (allZeroPrefix6 && (h[5] === 0xffff || h[5] === 0)) {
    return isDisallowedIPv4(hextetsToIPv4(h[6], h[7]))
  }

  // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64)
  if (h[0] === 0x0064 && h[1] === 0xff9b) {
    return true
  }

  // 100::/64 (discard-only)
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) {
    return true
  }

  // 2001::/32 (Teredo), 2001:2::/48 (benchmarking), 2001:db8::/32 (documentation)
  if (h[0] === 0x2001) {
    if (h[1] === 0x0000 || h[1] === 0x0db8) return true
    if (h[1] === 0x0002 && h[2] === 0x0000) return true
  }

  // 2002::/16 (6to4 tunneling)
  if (h[0] === 0x2002) {
    return isDisallowedIPv4(hextetsToIPv4(h[1], h[2]))
  }

  // fc00::/7 (Unique Local Addresses, includes fd00:ec2::254 AWS metadata)
  if ((h[0] & 0xfe00) === 0xfc00) {
    return true
  }

  // fe80::/10 (Link-local) and fec0::/10 (deprecated site-local)
  if ((h[0] & 0xffc0) === 0xfe80 || (h[0] & 0xffc0) === 0xfec0) {
    return true
  }

  // ff00::/8 (Multicast)
  if ((h[0] & 0xff00) === 0xff00) {
    return true
  }

  return false
}

export function isDisallowedIp(rawIp: string): boolean {
  const clean = rawIp.trim().replace(/^\[|\]$/g, '')
  const family = net.isIP(clean)
  if (family === 4) return isDisallowedIPv4(clean)
  if (family === 6) return isDisallowedIPv6(clean)
  return true
}

export async function defaultHostResolver(hostname: string): Promise<DnsAddress[]> {
  const results = await dns.promises.lookup(hostname, { all: true, verbatim: true })
  return results.map((r) => ({ address: r.address, family: r.family }))
}

function normalizeHostname(rawHostname: string): string {
  return rawHostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
}

function assertAllowedHostname(hostname: string, allowLocal: boolean): void {
  if (!hostname) {
    throw new SsrfBlockedError('Webhook URL missing host')
  }
  if (!allowLocal) {
    if (BLOCKED_HOSTNAMES.has(hostname)) {
      throw new SsrfBlockedError(`Webhook host "${hostname}" is not allowed`)
    }
    for (const suffix of BLOCKED_HOST_SUFFIXES) {
      if (hostname.endsWith(suffix)) {
        throw new SsrfBlockedError(`Webhook host "${hostname}" is not allowed`)
      }
    }
    const cleanIp = hostname.split('%')[0]
    if (net.isIP(cleanIp) !== 0 && isDisallowedIp(cleanIp)) {
      throw new SsrfBlockedError(`Webhook IP "${cleanIp}" is not allowed`)
    }
  }
}

export interface ValidateWebhookOptions {
  resolveHost?: HostResolver
  skipDns?: boolean
}

export async function validateWebhookUrl(
  rawUrl: string,
  options: ValidateWebhookOptions = {},
): Promise<URL> {
  const trimmed = rawUrl.trim()
  if (!trimmed || trimmed.length > 2048) {
    throw new SsrfBlockedError('Webhook URL is invalid or too long', 'VALIDATION')
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new SsrfBlockedError('Invalid webhook URL', 'VALIDATION')
  }

  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError('Webhook URL must not contain credentials', 'VALIDATION')
  }

  const isProd = process.env.NODE_ENV === 'production'
  const allowLocal = isLocalWebhookBypassAllowed()

  if (isProd) {
    if (parsed.protocol !== 'https:') {
      throw new SsrfBlockedError('Webhook URL must use https:// in production', 'VALIDATION')
    }
  } else if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new SsrfBlockedError('Webhook URL must use http(s)://', 'VALIDATION')
  }

  const hostname = normalizeHostname(parsed.hostname)
  assertAllowedHostname(hostname, allowLocal)

  if (!options.skipDns && !allowLocal && net.isIP(hostname.split('%')[0]) === 0) {
    const resolveHost = options.resolveHost ?? defaultHostResolver
    let addrs: DnsAddress[]
    try {
      addrs = await resolveHost(hostname)
    } catch {
      throw new SsrfBlockedError(`Could not resolve webhook hostname "${hostname}"`)
    }
    if (!addrs.length) {
      throw new SsrfBlockedError(`Webhook hostname "${hostname}" resolved to no addresses`)
    }
    for (const entry of addrs) {
      if (isDisallowedIp(entry.address)) {
        throw new SsrfBlockedError(
          `Webhook host "${hostname}" resolved to disallowed IP "${entry.address}"`,
        )
      }
    }
  }

  return parsed
}

export interface SafeWebhookDeliveryOptions {
  headers: Record<string, string>
  body: string
  timeoutMs?: number
  resolveHost?: HostResolver
}

/**
 * Delivers an HTTP(S) POST webhook with:
 * - Strict URL + protocol validation
 * - Connection-time DNS resolution pinned directly into net.connect lookup (prevents DNS rebinding)
 * - Automatic redirect suppression (3xx responses are never followed)
 */
export async function deliverSafeWebhook(
  rawUrl: string,
  options: SafeWebhookDeliveryOptions,
): Promise<{ status: number; blockedRedirect?: boolean }> {
  const parsed = await validateWebhookUrl(rawUrl, { skipDns: true })
  const allowLocal = isLocalWebhookBypassAllowed()
  const resolveHost = options.resolveHost ?? defaultHostResolver
  const timeoutMs = options.timeoutMs ?? 10_000
  const mod = parsed.protocol === 'https:' ? https : http

  return new Promise((resolve, reject) => {
    const customLookup: http.RequestOptions['lookup'] = (hostname, opts, cb) => {
      const cleanHost = normalizeHostname(hostname)
      const wantsAll = Boolean(opts && typeof opts === 'object' && opts.all)

      const finishOk = (addrs: DnsAddress[]) => {
        if (wantsAll) {
          ;(cb as unknown as (err: Error | null, addrs: DnsAddress[]) => void)(null, addrs)
        } else {
          cb(null, addrs[0].address, addrs[0].family)
        }
      }

      const cleanIp = cleanHost.split('%')[0]
      const ipFamily = net.isIP(cleanIp)
      if (ipFamily !== 0) {
        if (!allowLocal && isDisallowedIp(cleanIp)) {
          cb(new SsrfBlockedError(`Blocked connection to disallowed IP "${cleanIp}"`), '', 4)
          return
        }
        finishOk([{ address: cleanIp, family: ipFamily }])
        return
      }

      resolveHost(cleanHost)
        .then((addrs) => {
          if (!addrs.length) {
            cb(new SsrfBlockedError(`Hostname "${cleanHost}" resolved to no addresses`), '', 4)
            return
          }
          if (!allowLocal) {
            for (const entry of addrs) {
              if (isDisallowedIp(entry.address)) {
                cb(
                  new SsrfBlockedError(
                    `Blocked connection to disallowed IP "${entry.address}" for "${cleanHost}"`,
                  ),
                  '',
                  4,
                )
                return
              }
            }
          }
          finishOk(addrs)
        })
        .catch((err: unknown) => {
          cb(
            err instanceof Error ? err : new SsrfBlockedError('DNS lookup failed'),
            '',
            4,
          )
        })
    }

    const req = mod.request(
      parsed,
      {
        method: 'POST',
        headers: {
          ...options.headers,
          'Content-Length': String(Buffer.byteLength(options.body, 'utf8')),
        },
        agent: false,
        lookup: customLookup,
        timeout: timeoutMs,
      },
      (res) => {
        // Drain response body without following redirects
        res.resume()
        const status = res.statusCode ?? 0
        if (status >= 300 && status < 400) {
          resolve({ status, blockedRedirect: true })
          return
        }
        resolve({ status })
      },
    )

    req.on('timeout', () => {
      req.destroy(new Error('Webhook request timed out'))
    })

    req.on('error', (err) => {
      reject(err)
    })

    req.write(options.body)
    req.end()
  })
}
