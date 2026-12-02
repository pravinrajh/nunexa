import type { RateLimitPolicy, RateLimitPolicyName } from '@/backend/rate-limit/types'

function readInt(envKey: string, fallback: number): number {
  const raw = process.env[envKey]
  if (!raw) return fallback
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

export function getRateLimitPolicy(name: RateLimitPolicyName): RateLimitPolicy {
  switch (name) {
    case 'auth_signup':
      return {
        name,
        limit: readInt('RL_SIGNUP_LIMIT', 10),
        windowSeconds: readInt('RL_SIGNUP_WINDOW_SEC', 900),
        failurePolicy: 'fail_closed',
      }
    case 'auth_login':
      return {
        name,
        limit: readInt('RL_LOGIN_LIMIT', 20),
        windowSeconds: readInt('RL_LOGIN_WINDOW_SEC', 900),
        failurePolicy: 'fail_closed',
      }
    case 'auth_login_account':
      return {
        name,
        limit: readInt('RL_LOGIN_ACCOUNT_LIMIT', 10),
        windowSeconds: readInt('RL_LOGIN_WINDOW_SEC', 900),
        failurePolicy: 'fail_closed',
      }
    case 'guest_upload':
      return {
        name,
        limit: readInt('RL_GUEST_UPLOAD_LIMIT', 10),
        windowSeconds: readInt('RL_GUEST_UPLOAD_WINDOW_SEC', 3600),
        failurePolicy: 'fail_closed',
      }
    case 'auth_job_create':
      return {
        name,
        limit: readInt('RL_JOB_CREATE_LIMIT', 30),
        windowSeconds: readInt('RL_JOB_CREATE_WINDOW_SEC', 60),
        failurePolicy: 'fail_closed',
      }
    case 'job_confirm':
      return {
        name,
        limit: readInt('RL_JOB_CONFIRM_LIMIT', 60),
        windowSeconds: readInt('RL_JOB_CONFIRM_WINDOW_SEC', 60),
        failurePolicy: 'fail_closed',
      }
    case 'job_read':
      return {
        name,
        limit: readInt('RL_JOB_READ_LIMIT', 120),
        windowSeconds: readInt('RL_JOB_READ_WINDOW_SEC', 60),
        failurePolicy: 'fail_open',
      }
    case 'v1_extract_write':
      return {
        name,
        limit: readInt('RL_V1_EXTRACT_LIMIT', 60),
        windowSeconds: readInt('RL_V1_EXTRACT_WINDOW_SEC', 60),
        failurePolicy: 'fail_closed',
      }
    case 'v1_extract_org':
      return {
        name,
        limit: readInt('RL_V1_ORG_EXTRACT_LIMIT', 120),
        windowSeconds: readInt('RL_V1_EXTRACT_WINDOW_SEC', 60),
        failurePolicy: 'fail_closed',
      }
    case 'v1_mutation':
      return {
        name,
        limit: readInt('RL_V1_MUTATION_LIMIT', 30),
        windowSeconds: readInt('RL_V1_MUTATION_WINDOW_SEC', 60),
        failurePolicy: 'fail_closed',
      }
    case 'v1_read':
      return {
        name,
        limit: readInt('RL_V1_READ_LIMIT', 120),
        windowSeconds: readInt('RL_V1_READ_WINDOW_SEC', 60),
        failurePolicy: 'fail_open',
      }
    case 'billing_checkout':
      return {
        name,
        limit: readInt('RL_BILLING_LIMIT', 15),
        windowSeconds: readInt('RL_BILLING_WINDOW_SEC', 900),
        failurePolicy: 'fail_closed',
      }
    case 'billing_confirm':
      return {
        name,
        limit: readInt('RL_BILLING_CONFIRM_LIMIT', 20),
        windowSeconds: readInt('RL_BILLING_WINDOW_SEC', 900),
        failurePolicy: 'fail_closed',
      }
    case 'billing_webhook':
      return {
        name,
        limit: readInt('RL_BILLING_WEBHOOK_LIMIT', 120),
        windowSeconds: readInt('RL_BILLING_WEBHOOK_WINDOW_SEC', 60),
        failurePolicy: 'fail_open',
      }
    case 'webhook_register':
      return {
        name,
        limit: readInt('RL_WEBHOOK_REGISTER_LIMIT', 20),
        windowSeconds: readInt('RL_WEBHOOK_REGISTER_WINDOW_SEC', 900),
        failurePolicy: 'fail_closed',
      }
    case 'api_key_manage':
      return {
        name,
        limit: readInt('RL_API_KEY_LIMIT', 20),
        windowSeconds: readInt('RL_API_KEY_WINDOW_SEC', 900),
        failurePolicy: 'fail_closed',
      }
  }
}
