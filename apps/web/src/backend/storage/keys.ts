import path from 'path'

export class StorageError extends Error {
  readonly code: string
  readonly statusCode: number

  constructor(code: string, message: string, statusCode = 500) {
    super(message)
    this.name = 'StorageError'
    this.code = code
    this.statusCode = statusCode
  }
}

export class StorageObjectNotFoundError extends StorageError {
  constructor(message = 'Stored object not found') {
    super('OBJECT_NOT_FOUND', message, 404)
    this.name = 'StorageObjectNotFoundError'
  }
}

export class InvalidStorageKeyError extends StorageError {
  constructor(message = 'Invalid storage key') {
    super('INVALID_STORAGE_KEY', message, 400)
    this.name = 'InvalidStorageKeyError'
  }
}

export class StorageConfigurationError extends StorageError {
  constructor(message = 'Storage provider is not configured') {
    super('STORAGE_NOT_CONFIGURED', message, 503)
    this.name = 'StorageConfigurationError'
  }
}

export class StorageUnavailableError extends StorageError {
  constructor(message = 'Storage backend unavailable') {
    super('STORAGE_UNAVAILABLE', message, 503)
    this.name = 'StorageUnavailableError'
  }
}

export function sanitizeFileName(fileName: string): string {
  const base = path.posix.basename(String(fileName || '').replace(/\\/g, '/'))
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '')
  return cleaned || 'document.bin'
}

/**
 * Validate and normalize an object key (preventing path traversal, control chars, or pending placeholders).
 */
export function normalizeStorageKey(rawKey: string): string {
  if (!rawKey || typeof rawKey !== 'string') {
    throw new InvalidStorageKeyError('Storage key is required')
  }
  const trimmed = rawKey.trim()
  if (!trimmed || trimmed === 'pending') {
    throw new InvalidStorageKeyError('Storage key is not finalized')
  }
  if (trimmed.includes('\0') || trimmed.includes('\\')) {
    throw new InvalidStorageKeyError('Storage key contains disallowed characters')
  }
  if (trimmed.startsWith('/')) {
    throw new InvalidStorageKeyError('Storage key must be relative')
  }
  const segments = trimmed.split('/')
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    throw new InvalidStorageKeyError('Storage key contains invalid path segment')
  }
  return segments.join('/')
}

function sanitizeSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, '_') || 'unknown'
}

export function buildObjectKey(opts: {
  jobId: string
  fileName: string
  organizationId?: string | null
  guestSessionId?: string | null
  prefix?: string
}): string {
  const rawPrefix = (opts.prefix ?? process.env.STORAGE_KEY_PREFIX ?? 'uploads').trim()
  const cleanPrefix = rawPrefix.replace(/^\/+|\/+$/g, '')
  const safeName = sanitizeFileName(opts.fileName)
  const safeJob = sanitizeSegment(opts.jobId)

  let scope = 'shared'
  if (opts.guestSessionId) {
    scope = `guest_${sanitizeSegment(opts.guestSessionId)}`
  } else if (opts.organizationId) {
    scope = `org_${sanitizeSegment(opts.organizationId)}`
  }

  const parts = [cleanPrefix, scope, safeJob, safeName].filter(Boolean)
  return normalizeStorageKey(parts.join('/'))
}

export function sanitizeContentDispositionFilename(fileName: string): string {
  const base = path.posix.basename(String(fileName || 'document').replace(/\\/g, '/'))
  const cleaned = base.replace(/[^a-zA-Z0-9._ -]/g, '_').trim()
  return cleaned || 'document'
}
