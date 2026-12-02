import { NextResponse } from 'next/server'
import { logger } from '@/backend/logger'
import {
  extractClientIp,
  hashRateLimitIdentifier,
  type HeaderBag,
} from '@/backend/rate-limit/ip'
import { getRateLimitPolicy } from '@/backend/rate-limit/policies'
import {
  MemoryRateLimitProvider,
  TcpRedisRateLimitProvider,
  UpstashRedisRateLimitProvider,
} from '@/backend/rate-limit/providers'
import {
  RateLimitBackendError,
  RateLimitConfigurationError,
  type RateLimitBackendKind,
  type RateLimitDecision,
  type RateLimitPolicyName,
  type RateLimitProvider,
} from '@/backend/rate-limit/types'

export * from '@/backend/rate-limit/types'
export { extractClientIp, hashRateLimitIdentifier, getRateLimitPolicy }
export { MemoryRateLimitProvider, TcpRedisRateLimitProvider, UpstashRedisRateLimitProvider }

const defaultMemoryProvider = new MemoryRateLimitProvider()
let cachedProvider: { cacheKey: string; provider: RateLimitProvider } | null = null

export function resetRateLimitProvider(): void {
  if (cachedProvider?.provider.close) {
    void cachedProvider.provider.close()
  }
  cachedProvider = null
  defaultMemoryProvider.clear()
}

export function setRateLimitProviderForTests(provider: RateLimitProvider | null): void {
  cachedProvider = provider ? { cacheKey: '__test_override__', provider } : null
}

export function resolveRateLimitBackend(): {
  kind: RateLimitBackendKind
  upstashUrl?: string
  upstashToken?: string
  redisUrl?: string
} {
  const isProd = process.env.NODE_ENV === 'production'
  const raw = process.env.RATE_LIMIT_PROVIDER?.trim().toLowerCase()
  const upstashUrl = process.env.UPSTASH_REDIS_REST_URL?.trim()
  const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim()
  const redisUrl = process.env.REDIS_URL?.trim()

  if (raw === 'upstash') {
    if (!upstashUrl || !upstashToken) {
      throw new RateLimitConfigurationError(
        'RATE_LIMIT_PROVIDER=upstash requires UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN',
      )
    }
    return { kind: 'upstash', upstashUrl, upstashToken }
  }

  if (raw === 'redis') {
    if (!redisUrl) {
      throw new RateLimitConfigurationError('RATE_LIMIT_PROVIDER=redis requires REDIS_URL')
    }
    return { kind: 'redis', redisUrl }
  }

  if (raw === 'memory') {
    if (isProd && process.env.ALLOW_IN_MEMORY_RATE_LIMIT_IN_PROD !== 'true') {
      throw new RateLimitConfigurationError(
        'In-memory rate limiting is disallowed in production without ALLOW_IN_MEMORY_RATE_LIMIT_IN_PROD=true',
      )
    }
    return { kind: 'memory' }
  }

  if (raw) {
    throw new RateLimitConfigurationError(`Unsupported RATE_LIMIT_PROVIDER: ${raw}`)
  }

  // Auto-detect distributed backend if credentials are set
  if (upstashUrl && upstashToken) {
    return { kind: 'upstash', upstashUrl, upstashToken }
  }
  if (redisUrl) {
    return { kind: 'redis', redisUrl }
  }

  if (isProd && process.env.ALLOW_IN_MEMORY_RATE_LIMIT_IN_PROD !== 'true') {
    throw new RateLimitConfigurationError(
      'Distributed Redis rate limiting (UPSTASH_REDIS_REST_URL or REDIS_URL) is required in production',
    )
  }

  return { kind: 'memory' }
}

export function getRateLimitProvider(): RateLimitProvider {
  if (cachedProvider?.cacheKey === '__test_override__') {
    return cachedProvider.provider
  }
  const cfg = resolveRateLimitBackend()
  const cacheKey = JSON.stringify(cfg)
  if (!cachedProvider || cachedProvider.cacheKey !== cacheKey) {
    let provider: RateLimitProvider
    if (cfg.kind === 'upstash') {
      provider = new UpstashRedisRateLimitProvider(cfg.upstashUrl!, cfg.upstashToken!)
    } else if (cfg.kind === 'redis') {
      provider = new TcpRedisRateLimitProvider(cfg.redisUrl!)
    } else {
      provider = defaultMemoryProvider
    }
    cachedProvider = { cacheKey, provider }
  }
  return cachedProvider.provider
}

export interface RateLimitDimension {
  scope: 'ip' | 'user' | 'org' | 'key' | 'guest' | 'account'
  /** Identifier value (will be HMAC-hashed so raw secrets/emails/IPs are never stored). */
  value: string
  /** Optional custom policy override for this specific dimension (e.g. stricter per-account cap). */
  policy?: RateLimitPolicyName
}

export function rateLimitHeaders(decision: RateLimitDecision): Record<string, string> {
  const headers: Record<string, string> = {
    'X-RateLimit-Limit': String(decision.limit),
    'X-RateLimit-Remaining': String(decision.remaining),
    'X-RateLimit-Reset': String(decision.resetAt),
  }
  if (!decision.ok) {
    headers['Retry-After'] = String(decision.retryAfter)
  }
  return headers
}

export async function enforceRateLimit(opts: {
  policy: RateLimitPolicyName
  dimensions: RateLimitDimension[]
}): Promise<{ ok: true; headers: Record<string, string> } | { ok: false; response: NextResponse }> {
  const basePolicy = getRateLimitPolicy(opts.policy)

  try {
    const provider = getRateLimitProvider()
    let tightest: RateLimitDecision | null = null

    for (const dim of opts.dimensions) {
      if (!dim.value) continue
      const pol = dim.policy ? getRateLimitPolicy(dim.policy) : basePolicy
      const hashed = hashRateLimitIdentifier(dim.value)
      const key = `rl:v1:${pol.name}:${dim.scope}:${hashed}`
      const decision = await provider.consume(key, pol.limit, pol.windowSeconds)

      if (!decision.ok) {
        return {
          ok: false,
          response: NextResponse.json(
            {
              error: {
                code: 'RATE_LIMITED',
                message: `Too many requests (${pol.limit} per ${pol.windowSeconds}s). Retry after ${decision.retryAfter}s.`,
                retry_after: decision.retryAfter,
              },
            },
            {
              status: 429,
              headers: rateLimitHeaders(decision),
            },
          ),
        }
      }
      if (!tightest || decision.remaining < tightest.remaining) {
        tightest = decision
      }
    }

    return {
      ok: true,
      headers: tightest ? rateLimitHeaders(tightest) : {},
    }
  } catch (err) {
    const isConfigOrBackend =
      err instanceof RateLimitConfigurationError || err instanceof RateLimitBackendError
    const failurePolicy = basePolicy.failurePolicy

    if (failurePolicy === 'fail_closed') {
      return {
        ok: false,
        response: NextResponse.json(
          {
            error: {
              code: 'RATE_LIMITER_UNAVAILABLE',
              message: 'Service temporarily unavailable due to rate-limiter state',
            },
          },
          { status: 503 },
        ),
      }
    }

    if (isConfigOrBackend) {
      logger.warn('rate_limit_fail_open_backend_unavailable', {
        error_category: 'rate_limit',
        policy: basePolicy.name,
      })
    } else {
      logger.warn('rate_limit_fail_open_unexpected_error', {
        error_category: 'rate_limit',
        policy: basePolicy.name,
        error: err,
      })
    }
    return { ok: true, headers: {} }
  }
}

export function buildIpDimension(headers: HeaderBag, directIp?: string | null): RateLimitDimension {
  return {
    scope: 'ip',
    value: extractClientIp(headers, directIp),
  }
}

/**
 * Legacy sync helper retained only for non-prod unit compatibility; new code should use `enforceRateLimit`.
 */
export function checkRateLimit(
  identity: string,
): { ok: true } | { ok: false; retryAfter: number } {
  if (process.env.NODE_ENV === 'production') {
    throw new RateLimitConfigurationError('Synchronous in-memory checkRateLimit cannot be used in production')
  }
  let res: { ok: true } | { ok: false; retryAfter: number } = { ok: true }
  void defaultMemoryProvider.consume(`legacy:${hashRateLimitIdentifier(identity)}`, 60, 60).then((d) => {
    res = d.ok ? { ok: true } : { ok: false, retryAfter: d.retryAfter }
  })
  return res
}
