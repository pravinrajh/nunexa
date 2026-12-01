/** Simple in-memory sliding window — 60 req/min per identity (local/P4). */

type Bucket = { timestamps: number[] }

const buckets = new Map<string, Bucket>()
const WINDOW_MS = 60_000
const LIMIT = 60

export function checkRateLimit(identity: string): { ok: true } | { ok: false; retryAfter: number } {
  const now = Date.now()
  let b = buckets.get(identity)
  if (!b) {
    b = { timestamps: [] }
    buckets.set(identity, b)
  }
  b.timestamps = b.timestamps.filter((t) => now - t < WINDOW_MS)
  if (b.timestamps.length >= LIMIT) {
    const oldest = b.timestamps[0] ?? now
    const retryAfter = Math.max(1, Math.ceil((WINDOW_MS - (now - oldest)) / 1000))
    return { ok: false, retryAfter }
  }
  b.timestamps.push(now)
  return { ok: true }
}
