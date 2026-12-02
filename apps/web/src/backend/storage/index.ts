import { createHash } from 'crypto'
import { Readable, Transform } from 'stream'
import { assertSniffedUpload } from '@/backend/file-sniff'
import {
  InvalidStorageKeyError,
  StorageConfigurationError,
  StorageError,
  StorageObjectNotFoundError,
  StorageUnavailableError,
  buildObjectKey,
  normalizeStorageKey,
  sanitizeContentDispositionFilename,
  sanitizeFileName,
} from '@/backend/storage/keys'
import { LocalStorageProvider, resolveLocalUploadRoot } from '@/backend/storage/local-provider'
import { S3StorageProvider, type S3StorageConfig } from '@/backend/storage/s3-provider'
import type {
  SignedUrlOptions,
  StorageGetStreamResult,
  StorageObjectMetadata,
  StorageProvider,
  StorageProviderKind,
} from '@/backend/storage/types'

export * from '@/backend/storage/types'
export {
  InvalidStorageKeyError,
  StorageConfigurationError,
  StorageError,
  StorageObjectNotFoundError,
  StorageUnavailableError,
  buildObjectKey,
  normalizeStorageKey,
  sanitizeContentDispositionFilename,
  sanitizeFileName,
}
export { LocalStorageProvider, resolveLocalUploadRoot, S3StorageProvider }

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024

const ALLOWED = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/tiff',
])

let cachedProvider: { cacheKey: string; provider: StorageProvider } | null = null

export function resetStorageProviderCache(): void {
  cachedProvider = null
}

export function isLegacyLocalFallbackEnabled(): boolean {
  return process.env.ALLOW_LEGACY_LOCAL_FALLBACK !== 'false'
}

export function resolveStorageConfig():
  | { kind: 'local'; rootDir: string }
  | { kind: 's3' | 'r2'; s3: S3StorageConfig } {
  const isProd = process.env.NODE_ENV === 'production'
  const rawProvider = process.env.STORAGE_PROVIDER?.trim().toLowerCase()

  if (!rawProvider) {
    if (isProd && process.env.ALLOW_LOCAL_STORAGE_IN_PROD !== 'true') {
      throw new StorageConfigurationError(
        'STORAGE_PROVIDER must be set to r2 or s3 in production',
      )
    }
    return { kind: 'local', rootDir: resolveLocalUploadRoot() }
  }

  if (rawProvider === 'local') {
    if (isProd && process.env.ALLOW_LOCAL_STORAGE_IN_PROD !== 'true') {
      throw new StorageConfigurationError(
        'STORAGE_PROVIDER=local is disallowed in production without ALLOW_LOCAL_STORAGE_IN_PROD=true',
      )
    }
    return { kind: 'local', rootDir: resolveLocalUploadRoot() }
  }

  if (rawProvider !== 's3' && rawProvider !== 'r2') {
    throw new StorageConfigurationError(`Unsupported STORAGE_PROVIDER: ${rawProvider}`)
  }

  const kind: 's3' | 'r2' = rawProvider
  const bucket = process.env.STORAGE_BUCKET?.trim() || ''
  const endpoint = process.env.STORAGE_ENDPOINT?.trim() || undefined
  const region =
    process.env.STORAGE_REGION?.trim() ||
    process.env.AWS_REGION?.trim() ||
    (kind === 'r2' ? 'auto' : 'us-east-1')
  const accessKeyId =
    process.env.STORAGE_ACCESS_KEY_ID?.trim() || process.env.AWS_ACCESS_KEY_ID?.trim() || ''
  const secretAccessKey =
    process.env.STORAGE_SECRET_ACCESS_KEY?.trim() ||
    process.env.AWS_SECRET_ACCESS_KEY?.trim() ||
    ''

  if (!bucket || !accessKeyId || !secretAccessKey) {
    throw new StorageConfigurationError(
      'STORAGE_BUCKET, STORAGE_ACCESS_KEY_ID, and STORAGE_SECRET_ACCESS_KEY are required for S3/R2 storage',
    )
  }
  if (kind === 'r2' && !endpoint) {
    throw new StorageConfigurationError(
      'STORAGE_ENDPOINT is required when STORAGE_PROVIDER=r2',
    )
  }

  const forcePathStyleEnv = process.env.STORAGE_FORCE_PATH_STYLE?.trim().toLowerCase()
  const forcePathStyle =
    forcePathStyleEnv === 'true'
      ? true
      : forcePathStyleEnv === 'false'
        ? false
        : Boolean(endpoint)

  const signedUrlDefaultSeconds = Number(process.env.STORAGE_SIGNED_URL_TTL_SECONDS || 120)

  return {
    kind,
    s3: {
      kind,
      bucket,
      region,
      endpoint,
      accessKeyId,
      secretAccessKey,
      forcePathStyle,
      signedUrlDefaultSeconds: Number.isFinite(signedUrlDefaultSeconds)
        ? signedUrlDefaultSeconds
        : 120,
    },
  }
}

export function createStorageProvider(): StorageProvider {
  const cfg = resolveStorageConfig()
  if (cfg.kind === 'local') {
    return new LocalStorageProvider(cfg.rootDir)
  }
  return new S3StorageProvider(cfg.s3)
}

export function getStorageProvider(): StorageProvider {
  const cfg = resolveStorageConfig()
  const cacheKey = JSON.stringify(
    cfg.kind === 'local'
      ? { kind: 'local', rootDir: cfg.rootDir }
      : {
          kind: cfg.kind,
          bucket: cfg.s3.bucket,
          region: cfg.s3.region,
          endpoint: cfg.s3.endpoint,
          accessKeyId: cfg.s3.accessKeyId,
          forcePathStyle: cfg.s3.forcePathStyle,
          ttl: cfg.s3.signedUrlDefaultSeconds,
        },
  )
  if (!cachedProvider || cachedProvider.cacheKey !== cacheKey) {
    cachedProvider = {
      cacheKey,
      provider: cfg.kind === 'local' ? new LocalStorageProvider(cfg.rootDir) : new S3StorageProvider(cfg.s3),
    }
  }
  return cachedProvider.provider
}

export function getConfiguredStorageKind(): StorageProviderKind {
  return resolveStorageConfig().kind
}

/** Backward-compatible local upload root helper. */
export function uploadRoot(): string {
  return resolveLocalUploadRoot()
}

export function resolveUploadRoot(): string {
  return resolveLocalUploadRoot()
}

export function assertAllowedFile(
  mime: string,
  size: number,
  bytes?: Buffer,
  maxBytesOverride?: number,
): string {
  const maxBytes =
    typeof maxBytesOverride === 'number' && maxBytesOverride > 0
      ? maxBytesOverride
      : Number(process.env.MAX_UPLOAD_BYTES || DEFAULT_MAX_BYTES)
  if (!Number.isFinite(size) || size <= 0) {
    const err = new Error('Uploaded file is empty')
    ;(err as Error & { code: string }).code = 'UNSUPPORTED_TYPE'
    throw err
  }
  if (size > maxBytes) {
    const err = new Error(`Max file size is ${Math.round(maxBytes / 1024 / 1024)} MB`)
    ;(err as Error & { code: string }).code =
      typeof maxBytesOverride === 'number' ? 'MAX_FILE_SIZE_EXCEEDED' : 'FILE_TOO_LARGE'
    throw err
  }
  const normalized = mime === 'image/jpg' ? 'image/jpeg' : mime
  if (!ALLOWED.has(normalized) && !ALLOWED.has(mime) && mime !== 'application/octet-stream') {
    const err = new Error('Unsupported file type. Use PDF, PNG, JPG, WEBP, or TIFF.')
    ;(err as Error & { code: string }).code = 'UNSUPPORTED_TYPE'
    throw err
  }
  if (bytes) {
    return assertSniffedUpload(bytes, mime || 'application/octet-stream')
  }
  return normalized
}

/**
 * Backward-compatible upload helper: stores data under the active StorageProvider
 * (local disk in dev, S3/R2 in split cloud production).
 */
export async function saveUpload(
  jobId: string,
  fileName: string,
  data: Buffer,
  opts?: {
    contentType?: string
    organizationId?: string | null
    guestSessionId?: string | null
  },
): Promise<string> {
  const provider = getStorageProvider()
  const key = buildObjectKey({
    jobId,
    fileName,
    organizationId: opts?.organizationId,
    guestSessionId: opts?.guestSessionId,
  })
  const sha256 = createHash('sha256').update(data).digest('hex')
  await provider.putObject({
    key,
    body: data,
    contentType: opts?.contentType || 'application/octet-stream',
    contentLength: data.length,
    sha256,
  })
  return key
}

/**
 * Memory-safe upload helper for Web `File` objects:
 * sniffs magic bytes from only the first 64 bytes before streaming the rest to storage.
 */
export async function validateAndUploadJobFile(opts: {
  jobId: string
  file: File
  organizationId?: string | null
  guestSessionId?: string | null
  maxFileBytes?: number
}): Promise<{ storageKey: string; mimeType: string; sha256: string }> {
  const { file } = opts
  const headerSlice = Buffer.from(await file.slice(0, 64).arrayBuffer())
  const mimeType = assertAllowedFile(
    file.type || 'application/octet-stream',
    file.size,
    headerSlice,
    opts.maxFileBytes,
  )

  const provider = getStorageProvider()
  const storageKey = buildObjectKey({
    jobId: opts.jobId,
    fileName: file.name,
    organizationId: opts.organizationId,
    guestSessionId: opts.guestSessionId,
  })

  const hash = createHash('sha256')
  if (typeof file.stream === 'function') {
    const webStream = file.stream() as Parameters<typeof Readable.fromWeb>[0]
    const hasher = new Transform({
      transform(chunk, _enc, cb) {
        hash.update(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        cb(null, chunk)
      },
    })
    const nodeStream = Readable.fromWeb(webStream).pipe(hasher)
    await provider.putObject({
      key: storageKey,
      body: nodeStream,
      contentType: mimeType,
      contentLength: file.size,
    })
    return { storageKey, mimeType, sha256: hash.digest('hex') }
  }

  const buf = Buffer.from(await file.arrayBuffer())
  const sha256 = hash.update(buf).digest('hex')
  await provider.putObject({
    key: storageKey,
    body: buf,
    contentType: mimeType,
    contentLength: buf.length,
    sha256,
  })
  return { storageKey, mimeType, sha256 }
}

export async function headStorageObjectWithFallback(
  rawKey: string,
  providerOverride?: StorageProvider,
): Promise<{ metadata: StorageObjectMetadata; isLegacyLocal: boolean } | null> {
  const key = normalizeStorageKey(rawKey)
  const provider = providerOverride ?? getStorageProvider()
  const primary = await provider.headObject(key)
  if (primary) {
    return { metadata: primary, isLegacyLocal: provider.kind === 'local' }
  }
  if (provider.kind !== 'local' && isLegacyLocalFallbackEnabled()) {
    const local = new LocalStorageProvider()
    const legacy = await local.headObject(key)
    if (legacy) {
      return { metadata: legacy, isLegacyLocal: true }
    }
  }
  return null
}

export async function getStorageStreamWithFallback(
  rawKey: string,
  providerOverride?: StorageProvider,
): Promise<StorageGetStreamResult & { isLegacyLocal: boolean }> {
  const key = normalizeStorageKey(rawKey)
  const provider = providerOverride ?? getStorageProvider()
  try {
    const res = await provider.getObjectStream(key)
    return { ...res, isLegacyLocal: provider.kind === 'local' }
  } catch (err) {
    if (
      err instanceof StorageObjectNotFoundError &&
      provider.kind !== 'local' &&
      isLegacyLocalFallbackEnabled()
    ) {
      const local = new LocalStorageProvider()
      const res = await local.getObjectStream(key)
      return { ...res, isLegacyLocal: true }
    }
    throw err
  }
}

export async function deleteStorageObjectWithFallback(
  rawKey: string,
  providerOverride?: StorageProvider,
): Promise<boolean> {
  if (!rawKey || rawKey === 'pending') return false
  const key = normalizeStorageKey(rawKey)
  const provider = providerOverride ?? getStorageProvider()
  let deleted = false
  try {
    deleted = await provider.deleteObject(key)
  } catch {
    // Let caller inspect or continue cleaning legacy local copy if applicable
  }
  if (provider.kind !== 'local' && isLegacyLocalFallbackEnabled()) {
    const local = new LocalStorageProvider()
    const localDeleted = await local.deleteObject(key).catch(() => false)
    deleted = deleted || localDeleted
  }
  return deleted
}

export async function getDownloadTargetWithFallback(
  rawKey: string,
  opts?: SignedUrlOptions,
  providerOverride?: StorageProvider,
): Promise<
  | { mode: 'signed_url'; url: string; expiresInSeconds: number; metadata: StorageObjectMetadata }
  | { mode: 'stream'; metadata: StorageObjectMetadata; isLegacyLocal: boolean }
> {
  const key = normalizeStorageKey(rawKey)
  const provider = providerOverride ?? getStorageProvider()

  const head = await provider.headObject(key)
  if (head) {
    if (provider.kind !== 'local') {
      const signed = await provider.getSignedDownloadUrl(key, opts)
      if (signed) {
        return {
          mode: 'signed_url',
          url: signed.url,
          expiresInSeconds: signed.expiresInSeconds,
          metadata: head,
        }
      }
    }
    return { mode: 'stream', metadata: head, isLegacyLocal: provider.kind === 'local' }
  }

  if (provider.kind !== 'local' && isLegacyLocalFallbackEnabled()) {
    const local = new LocalStorageProvider()
    const legacyHead = await local.headObject(key)
    if (legacyHead) {
      return { mode: 'stream', metadata: legacyHead, isLegacyLocal: true }
    }
  }

  throw new StorageObjectNotFoundError()
}
