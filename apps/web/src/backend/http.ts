import { randomUUID } from 'crypto'
import { NextResponse } from 'next/server'
import { logger } from '@/backend/logger'
import { SsrfBlockedError } from '@/backend/ssrf'
import { StorageError } from '@/backend/storage'

const SAFE_REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,128}$/

type HeadersLike =
  | Headers
  | { get(name: string): string | null | undefined }
  | Record<string, string | string[] | undefined>

function readHeader(headers: HeadersLike | undefined, name: string): string | null {
  if (!headers) return null
  if (typeof (headers as { get?: unknown }).get === 'function') {
    return (headers as { get(k: string): string | null | undefined }).get(name) ?? null
  }
  const rec = headers as Record<string, string | string[] | undefined>
  const target = name.toLowerCase()
  for (const [k, v] of Object.entries(rec)) {
    if (k.toLowerCase() === target) {
      return Array.isArray(v) ? v[0] ?? null : v ?? null
    }
  }
  return null
}

export function getOrCreateRequestId(
  req?: { headers?: HeadersLike } | null,
): string {
  const candidate =
    readHeader(req?.headers, 'x-request-id') ||
    readHeader(req?.headers, 'x-correlation-id')
  if (candidate) {
    const trimmed = candidate.trim()
    if (SAFE_REQUEST_ID_RE.test(trimmed)) {
      return trimmed
    }
  }
  return randomUUID()
}

export function withRequestIdHeader(
  res: NextResponse,
  requestId: string,
): NextResponse {
  res.headers.set('X-Request-Id', requestId)
  return res
}

export function apiErrorResponse(opts: {
  code: string
  message: string
  status: number
  requestId: string
  extra?: Record<string, unknown>
  headers?: Record<string, string>
}): NextResponse {
  const res = NextResponse.json(
    {
      error: {
        code: opts.code,
        message: opts.message,
        request_id: opts.requestId,
        ...(opts.extra ?? {}),
      },
    },
    { status: opts.status, headers: opts.headers },
  )
  res.headers.set('X-Request-Id', opts.requestId)
  return res
}

export interface HandleRouteErrorOptions {
  requestId: string
  route: string
  method?: string
  organizationId?: string | null
  jobId?: string | null
  userId?: string | null
  defaultCode?: string
  defaultMessage?: string
  statusMap?: Record<string, number>
  safeMessagesByCode?: Record<string, string>
}

const DEFAULT_CLIENT_SAFE_STATUS: Record<string, number> = {
  VALIDATION: 400,
  INVALID_INPUT: 400,
  INVALID_EMAIL: 422,
  WEAK_PASSWORD: 422,
  EMAIL_TAKEN: 409,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  JOB_NOT_FOUND: 404,
  TEMPLATE_NOT_FOUND: 404,
  TEMPLATE_NOT_PUBLISHED: 409,
  NO_FILE: 400,
  NO_FIELDS: 400,
  UNSUPPORTED_TYPE: 400,
  ORDER_MISMATCH: 400,
  FILE_TOO_LARGE: 413,
  MAX_FILE_SIZE_EXCEEDED: 413,
  MAX_PAGES_PER_JOB_EXCEEDED: 422,
  QUOTA_EXCEEDED: 402,
  GUEST_QUOTA_EXCEEDED: 402,
  INSUFFICIENT_QUOTA: 402,
  PLAN_LIMIT_EXCEEDED: 402,
  PAYMENT_REQUIRED: 402,
  SUBSCRIPTION_EXPIRED: 402,
  PAYMENT_REPLAY: 409,
  PAYMENT_CONFLICT: 409,
  INVALID_STATE: 409,
  CURRENCY_MISMATCH: 400,
  AMOUNT_MISMATCH: 400,
  BILLING_UNAVAILABLE: 503,
  RAZORPAY_ERROR: 502,
  STORAGE_UNAVAILABLE: 503,
}

const SAFE_5XX_MESSAGES: Record<string, string> = {
  BILLING_UNAVAILABLE: 'Payment gateway is temporarily unavailable',
  RAZORPAY_ERROR: 'Payment provider request failed',
  STORAGE_UNAVAILABLE: 'Document storage service is temporarily unavailable',
  STORAGE_UPLOAD_FAILED: 'Failed to store uploaded document',
  INTERNAL: 'An internal error occurred',
}

export function handleRouteError(
  err: unknown,
  ctx: HandleRouteErrorOptions,
): NextResponse {
  if (err instanceof StorageError) {
    const isServer = err.statusCode >= 500
    const logFn = isServer ? logger.error : logger.warn
    logFn('route_storage_error', {
      request_id: ctx.requestId,
      route: ctx.route,
      method: ctx.method,
      organization_id: ctx.organizationId ?? null,
      job_id: ctx.jobId ?? null,
      error_category: 'storage',
      error: err,
    })
    return apiErrorResponse({
      code: err.code,
      message: isServer ? SAFE_5XX_MESSAGES.STORAGE_UNAVAILABLE : err.message,
      status: err.statusCode,
      requestId: ctx.requestId,
    })
  }

  if (err instanceof SsrfBlockedError) {
    logger.warn('route_ssrf_blocked', {
      request_id: ctx.requestId,
      route: ctx.route,
      method: ctx.method,
      organization_id: ctx.organizationId ?? null,
      job_id: ctx.jobId ?? null,
      error_category: 'ssrf_validation',
      error: err,
    })
    return apiErrorResponse({
      code: 'VALIDATION',
      message: err.message,
      status: 400,
      requestId: ctx.requestId,
    })
  }

  const typed = err as { code?: unknown; statusCode?: unknown; message?: unknown; checkout?: unknown }
  const code =
    typeof typed?.code === 'string' && typed.code.trim()
      ? typed.code.trim()
      : ctx.defaultCode ?? 'INTERNAL'

  const mergedStatusMap = {
    ...DEFAULT_CLIENT_SAFE_STATUS,
    ...(ctx.statusMap ?? {}),
  }

  let status = 500
  if (code in mergedStatusMap) {
    status = mergedStatusMap[code]
  } else if (typeof typed?.statusCode === 'number' && typed.statusCode >= 400 && typed.statusCode <= 599) {
    status = typed.statusCode
  }

  const isServerError = status >= 500
  const category = isServerError
    ? code === 'BILLING_UNAVAILABLE' || code === 'RAZORPAY_ERROR'
      ? 'upstream_billing'
      : 'internal_error'
    : 'domain_validation'

  if (isServerError) {
    logger.error('route_internal_error', {
      request_id: ctx.requestId,
      route: ctx.route,
      method: ctx.method,
      organization_id: ctx.organizationId ?? null,
      job_id: ctx.jobId ?? null,
      user_id: ctx.userId ?? null,
      error_category: category,
      error_code: code,
      error: err,
    })
  } else {
    logger.warn('route_client_error', {
      request_id: ctx.requestId,
      route: ctx.route,
      method: ctx.method,
      organization_id: ctx.organizationId ?? null,
      job_id: ctx.jobId ?? null,
      error_category: category,
      error_code: code,
    })
  }

  const publicMessage = isServerError
    ? ctx.safeMessagesByCode?.[code] ??
      SAFE_5XX_MESSAGES[code] ??
      ctx.defaultMessage ??
      'An internal error occurred'
    : ctx.safeMessagesByCode?.[code] ??
      (typeof typed?.message === 'string' && typed.message.trim()
        ? typed.message
        : ctx.defaultMessage ?? 'Request failed')

  const extra = typed?.checkout !== undefined ? { checkout: Boolean(typed.checkout) } : undefined

  const publicCode = isServerError
    ? code in SAFE_5XX_MESSAGES || (ctx.safeMessagesByCode && code in ctx.safeMessagesByCode)
      ? code
      : ctx.defaultCode ?? 'INTERNAL'
    : code

  return apiErrorResponse({
    code: publicCode,
    message: publicMessage,
    status,
    requestId: ctx.requestId,
    extra,
  })
}
