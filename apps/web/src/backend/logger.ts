export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
}

const SENSITIVE_KEY_RE =
  /pass(word)?|secret|token|authorization|cookie|signature|api_?key|access_?key|webhook_?secret|raw_?body|extracted(_?json)?|preview(_?markdown)?|kyc|aadhaar|pan_?number|passport|credit_?card|cvv|ssn|file_?bytes|buffer/i

const MAX_DEPTH = 5
const MAX_STRING_LEN = 1000

export function getConfiguredLogLevel(): LogLevel {
  const raw = (process.env.LOG_LEVEL || 'info').trim().toLowerCase()
  if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error') {
    return raw
  }
  return 'info'
}

export function scrubSensitiveString(value: string): string {
  let out = value
  // Database / Redis connection URIs with embedded credentials
  out = out.replace(
    /((?:postgres(?:ql)?|rediss?|amqp|https?):\/\/)([^:/\s@]+):([^@\s]+)@/gi,
    '$1[REDACTED]:[REDACTED]@',
  )
  // Bearer tokens & Nunexa / Razorpay / Webhook / AWS key prefixes
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
  out = out.replace(/\bnx_live_[A-Za-z0-9_-]+/g, 'nx_live_[REDACTED]')
  out = out.replace(/\bwhsec_[A-Za-z0-9_-]+/g, 'whsec_[REDACTED]')
  out = out.replace(/\brzp_(?:live|test)_[A-Za-z0-9]+/g, 'rzp_[REDACTED]')
  out = out.replace(/\bAKIA[0-9A-Z]{16}\b/g, 'AKIA[REDACTED]')
  if (out.length > MAX_STRING_LEN) {
    out = `${out.slice(0, MAX_STRING_LEN)}...[truncated]`
  }
  return out
}

export function serializeErrorForLog(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) {
    return { message: scrubSensitiveString(String(err)) }
  }
  const withCode = err as Error & { code?: unknown; statusCode?: unknown; name?: string }
  const includeStack =
    process.env.LOG_STACKS === 'true' || process.env.NODE_ENV !== 'production'
  const serialized: Record<string, unknown> = {
    name: err.name || 'Error',
    message: scrubSensitiveString(err.message || 'Unknown error'),
  }
  if (typeof withCode.code === 'string' || typeof withCode.code === 'number') {
    serialized.code = withCode.code
  }
  if (typeof withCode.statusCode === 'number') {
    serialized.status_code = withCode.statusCode
  }
  if (includeStack && err.stack) {
    serialized.stack = scrubSensitiveString(err.stack)
  }
  return serialized
}

export function sanitizeLogValue(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return scrubSensitiveString(value)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (value instanceof Date) return value.toISOString()
  if (value instanceof Error) return serializeErrorForLog(value)

  if (typeof value !== 'object') return String(value)

  if (seen.has(value)) return '[Circular]'
  if (depth >= MAX_DEPTH) return '[MaxDepth]'
  seen.add(value)

  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => sanitizeLogValue(item, depth + 1, seen))
  }

  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = '[REDACTED]'
      continue
    }
    if (v === undefined) continue
    out[k] = sanitizeLogValue(v, depth + 1, seen)
  }
  return out
}

export interface LogFields {
  request_id?: string
  route?: string
  method?: string
  organization_id?: string | null
  job_id?: string | null
  user_id?: string | null
  error_category?: string
  error?: unknown
  [key: string]: unknown
}

function shouldEmit(level: LogLevel): boolean {
  return LEVEL_RANK[level] >= LEVEL_RANK[getConfiguredLogLevel()]
}

function emit(level: LogLevel, msg: string, fields?: LogFields): void {
  if (!shouldEmit(level)) return
  const cleanFields = fields
    ? (sanitizeLogValue(fields) as Record<string, unknown>)
    : undefined

  const entry: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level,
    service: 'nunexa-web',
    msg: scrubSensitiveString(msg),
    ...(cleanFields ?? {}),
  }

  const line = JSON.stringify(entry)
  if (level === 'error') {
    console.error(line)
  } else if (level === 'warn') {
    console.warn(line)
  } else if (level === 'debug') {
    console.debug(line)
  } else {
    console.info(line)
  }
}

export const logger = {
  debug: (msg: string, fields?: LogFields) => emit('debug', msg, fields),
  info: (msg: string, fields?: LogFields) => emit('info', msg, fields),
  warn: (msg: string, fields?: LogFields) => emit('warn', msg, fields),
  error: (msg: string, fields?: LogFields) => emit('error', msg, fields),
}
