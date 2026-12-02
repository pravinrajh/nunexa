export type RateLimitBackendKind = 'memory' | 'upstash' | 'redis'

export type RateLimitFailurePolicy = 'fail_closed' | 'fail_open'

export type RateLimitPolicyName =
  | 'auth_signup'
  | 'auth_login'
  | 'auth_login_account'
  | 'guest_upload'
  | 'auth_job_create'
  | 'job_confirm'
  | 'job_read'
  | 'v1_extract_write'
  | 'v1_extract_org'
  | 'v1_mutation'
  | 'v1_read'
  | 'billing_checkout'
  | 'billing_confirm'
  | 'billing_webhook'
  | 'webhook_register'
  | 'api_key_manage'

export interface RateLimitPolicy {
  name: RateLimitPolicyName
  limit: number
  windowSeconds: number
  failurePolicy: RateLimitFailurePolicy
}

export interface RateLimitDecision {
  ok: boolean
  limit: number
  remaining: number
  resetAt: number
  retryAfter: number
  backend: RateLimitBackendKind
}

export interface RateLimitProvider {
  readonly kind: RateLimitBackendKind
  consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitDecision>
  close?(): Promise<void>
}

export class RateLimitConfigurationError extends Error {
  readonly code = 'RATE_LIMITER_NOT_CONFIGURED'
  constructor(message: string) {
    super(message)
    this.name = 'RateLimitConfigurationError'
  }
}

export class RateLimitBackendError extends Error {
  readonly code = 'RATE_LIMITER_UNAVAILABLE'
  constructor(message: string) {
    super(message)
    this.name = 'RateLimitBackendError'
  }
}
