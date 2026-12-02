import Redis from 'ioredis'
import {
  RateLimitBackendError,
  RateLimitConfigurationError,
  type RateLimitDecision,
  type RateLimitProvider,
} from '@/backend/rate-limit/types'

/**
 * Atomic Redis Lua fixed-window counter.
 * Increments key; on first hit sets PEXPIRE to windowMs; returns [count, ttlMs].
 */
const LUA_WINDOW_INCR = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  return { current, tonumber(ARGV[1]) }
end
local ttl = redis.call("PTTL", KEYS[1])
if ttl < 0 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return { current, ttl }
`

export class MemoryRateLimitProvider implements RateLimitProvider {
  readonly kind = 'memory' as const
  private readonly buckets = new Map<string, { timestamps: number[] }>()

  clear(): void {
    this.buckets.clear()
  }

  async consume(
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<RateLimitDecision> {
    const now = Date.now()
    const windowMs = windowSeconds * 1000
    let bucket = this.buckets.get(key)
    if (!bucket) {
      bucket = { timestamps: [] }
      this.buckets.set(key, bucket)
    }
    bucket.timestamps = bucket.timestamps.filter((ts) => now - ts < windowMs)
    if (bucket.timestamps.length >= limit) {
      const oldest = bucket.timestamps[0] ?? now
      const resetAt = oldest + windowMs
      const retryAfter = Math.max(1, Math.ceil((resetAt - now) / 1000))
      return {
        ok: false,
        limit,
        remaining: 0,
        resetAt: Math.ceil(resetAt / 1000),
        retryAfter,
        backend: 'memory',
      }
    }
    bucket.timestamps.push(now)
    const oldest = bucket.timestamps[0] ?? now
    const resetAt = Math.ceil((oldest + windowMs) / 1000)
    return {
      ok: true,
      limit,
      remaining: Math.max(0, limit - bucket.timestamps.length),
      resetAt,
      retryAfter: 0,
      backend: 'memory',
    }
  }
}

export class UpstashRedisRateLimitProvider implements RateLimitProvider {
  readonly kind = 'upstash' as const
  private readonly url: string
  private readonly token: string
  private readonly timeoutMs: number

  constructor(url: string, token: string, timeoutMs = 2000) {
    if (!url || !token) {
      throw new RateLimitConfigurationError(
        'UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are required',
      )
    }
    this.url = url.replace(/\/+$/, '')
    this.token = token
    this.timeoutMs = timeoutMs
  }

  async consume(
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<RateLimitDecision> {
    const windowMs = windowSeconds * 1000
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)

    try {
      const res = await fetch(this.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(['EVAL', LUA_WINDOW_INCR, '1', key, String(windowMs)]),
        signal: controller.signal,
      })
      if (!res.ok) {
        throw new RateLimitBackendError(`Upstash REST returned HTTP ${res.status}`)
      }
      const payload = (await res.json()) as { result?: unknown; error?: string }
      if (payload.error || !Array.isArray(payload.result)) {
        throw new RateLimitBackendError('Upstash REST returned invalid response')
      }
      const count = Number(payload.result[0] ?? 0)
      const ttlMs = Math.max(1000, Number(payload.result[1] ?? windowMs))
      const resetAt = Math.ceil((Date.now() + ttlMs) / 1000)
      const retryAfter = Math.max(1, Math.ceil(ttlMs / 1000))
      const ok = count <= limit
      return {
        ok,
        limit,
        remaining: Math.max(0, limit - count),
        resetAt,
        retryAfter: ok ? 0 : retryAfter,
        backend: 'upstash',
      }
    } catch (err) {
      if (err instanceof RateLimitBackendError) throw err
      throw new RateLimitBackendError('Upstash rate-limit request failed')
    } finally {
      clearTimeout(timer)
    }
  }
}

export class TcpRedisRateLimitProvider implements RateLimitProvider {
  readonly kind = 'redis' as const
  private readonly client: Redis

  constructor(redisUrl: string, clientOverride?: Redis) {
    if (!redisUrl) {
      throw new RateLimitConfigurationError('REDIS_URL is required for redis rate limiting')
    }
    this.client =
      clientOverride ??
      new Redis(redisUrl, {
        lazyConnect: true,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 1,
        connectTimeout: 1500,
        commandTimeout: 1500,
      })
  }

  async consume(
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<RateLimitDecision> {
    const windowMs = windowSeconds * 1000
    try {
      if (this.client.status === 'wait') {
        await this.client.connect()
      }
      const res = (await this.client.eval(
        LUA_WINDOW_INCR,
        1,
        key,
        String(windowMs),
      )) as [number | string, number | string]
      if (!Array.isArray(res)) {
        throw new RateLimitBackendError('Redis EVAL returned invalid response')
      }
      const count = Number(res[0] ?? 0)
      const ttlMs = Math.max(1000, Number(res[1] ?? windowMs))
      const resetAt = Math.ceil((Date.now() + ttlMs) / 1000)
      const retryAfter = Math.max(1, Math.ceil(ttlMs / 1000))
      const ok = count <= limit
      return {
        ok,
        limit,
        remaining: Math.max(0, limit - count),
        resetAt,
        retryAfter: ok ? 0 : retryAfter,
        backend: 'redis',
      }
    } catch (err) {
      if (err instanceof RateLimitBackendError) throw err
      throw new RateLimitBackendError('Redis rate-limit evaluation failed')
    }
  }

  async close(): Promise<void> {
    try {
      await this.client.quit()
    } catch {
      this.client.disconnect()
    }
  }
}
