import { Readable } from 'stream'
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import {
  StorageConfigurationError,
  StorageObjectNotFoundError,
  StorageUnavailableError,
  normalizeStorageKey,
  sanitizeContentDispositionFilename,
} from '@/backend/storage/keys'
import type {
  SignedDownloadUrl,
  SignedUrlOptions,
  StorageGetStreamResult,
  StorageObjectMetadata,
  StorageProvider,
  StoragePutOptions,
} from '@/backend/storage/types'

export interface S3StorageConfig {
  kind: 's3' | 'r2'
  bucket: string
  region: string
  endpoint?: string
  accessKeyId: string
  secretAccessKey: string
  forcePathStyle: boolean
  signedUrlDefaultSeconds: number
}

function isNotFoundS3Error(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } }
  return (
    e.$metadata?.httpStatusCode === 404 ||
    e.name === 'NoSuchKey' ||
    e.name === 'NotFound' ||
    e.Code === 'NoSuchKey'
  )
}

function toNodeReadable(body: unknown): Readable {
  if (!body) {
    throw new StorageObjectNotFoundError('Empty object stream from storage')
  }
  if (body instanceof Readable) return body
  if (typeof (body as { transformToByteArray?: () => Promise<Uint8Array> }).transformToByteArray === 'function') {
    const webBody = body as { getReader?: () => unknown; transformToWebStream?: () => unknown }
    if (typeof webBody.transformToWebStream === 'function') {
      return Readable.fromWeb(webBody.transformToWebStream() as Parameters<typeof Readable.fromWeb>[0])
    }
  }
  if (typeof (body as { getReader?: () => unknown }).getReader === 'function') {
    return Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0])
  }
  throw new StorageUnavailableError('Unsupported response stream from object storage')
}

export class S3StorageProvider implements StorageProvider {
  readonly kind: 's3' | 'r2'
  private readonly client: S3Client
  private readonly bucket: string
  private readonly defaultTtl: number

  constructor(config: S3StorageConfig, clientOverride?: S3Client) {
    if (!config.bucket || !config.accessKeyId || !config.secretAccessKey) {
      throw new StorageConfigurationError('Missing S3/R2 bucket or credentials')
    }
    if (config.kind === 'r2' && !config.endpoint) {
      throw new StorageConfigurationError('STORAGE_ENDPOINT is required when STORAGE_PROVIDER=r2')
    }

    this.kind = config.kind
    this.bucket = config.bucket
    this.defaultTtl = Math.min(300, Math.max(30, config.signedUrlDefaultSeconds || 120))
    this.client =
      clientOverride ??
      new S3Client({
        region: config.region || (config.kind === 'r2' ? 'auto' : 'us-east-1'),
        endpoint: config.endpoint || undefined,
        forcePathStyle: config.forcePathStyle,
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
        credentials: {
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
        },
      })
  }

  async putObject(opts: StoragePutOptions): Promise<StorageObjectMetadata> {
    const key = normalizeStorageKey(opts.key)
    const meta: Record<string, string> = { ...(opts.metadata ?? {}) }
    if (opts.sha256) meta.sha256 = opts.sha256

    try {
      const res = await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: opts.body,
          ContentType: opts.contentType || 'application/octet-stream',
          ...(opts.contentLength != null ? { ContentLength: opts.contentLength } : {}),
          ...(Object.keys(meta).length ? { Metadata: meta } : {}),
        }),
      )
      return {
        key,
        contentLength:
          opts.contentLength ??
          (Buffer.isBuffer(opts.body) || opts.body instanceof Uint8Array ? opts.body.byteLength : 0),
        contentType: opts.contentType,
        etag: res.ETag?.replace(/"/g, ''),
        sha256: opts.sha256,
        provider: this.kind,
      }
    } catch (err) {
      if (err instanceof StorageConfigurationError) throw err
      throw new StorageUnavailableError('Failed to write object to cloud storage')
    }
  }

  async headObject(rawKey: string): Promise<StorageObjectMetadata | null> {
    const key = normalizeStorageKey(rawKey)
    try {
      const res = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
      )
      return {
        key,
        contentLength: Number(res.ContentLength ?? 0),
        contentType: res.ContentType,
        etag: res.ETag?.replace(/"/g, ''),
        sha256: res.Metadata?.sha256,
        lastModified: res.LastModified,
        provider: this.kind,
      }
    } catch (err) {
      if (isNotFoundS3Error(err)) return null
      throw new StorageUnavailableError('Failed to inspect object in cloud storage')
    }
  }

  async exists(rawKey: string): Promise<boolean> {
    const head = await this.headObject(rawKey)
    return head !== null
  }

  async getObjectStream(rawKey: string): Promise<StorageGetStreamResult> {
    const key = normalizeStorageKey(rawKey)
    try {
      const res = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
      )
      const stream = toNodeReadable(res.Body)
      return {
        stream,
        metadata: {
          key,
          contentLength: Number(res.ContentLength ?? 0),
          contentType: res.ContentType,
          etag: res.ETag?.replace(/"/g, ''),
          sha256: res.Metadata?.sha256,
          lastModified: res.LastModified,
          provider: this.kind,
        },
      }
    } catch (err) {
      if (isNotFoundS3Error(err)) {
        throw new StorageObjectNotFoundError()
      }
      if (err instanceof StorageObjectNotFoundError) throw err
      throw new StorageUnavailableError('Failed to read object from cloud storage')
    }
  }

  async getObjectBuffer(rawKey: string): Promise<Buffer> {
    const { stream } = await this.getObjectStream(rawKey)
    const chunks: Buffer[] = []
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    }
    return Buffer.concat(chunks)
  }

  async deleteObject(rawKey: string): Promise<boolean> {
    const key = normalizeStorageKey(rawKey)
    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
      )
      return true
    } catch (err) {
      if (isNotFoundS3Error(err)) return false
      throw new StorageUnavailableError('Failed to delete object from cloud storage')
    }
  }

  async getSignedDownloadUrl(
    rawKey: string,
    opts?: SignedUrlOptions,
  ): Promise<SignedDownloadUrl> {
    const key = normalizeStorageKey(rawKey)
    const expiresInSeconds = Math.min(
      300,
      Math.max(30, Math.floor(opts?.expiresInSeconds ?? this.defaultTtl)),
    )
    const safeName = opts?.downloadFileName
      ? sanitizeContentDispositionFilename(opts.downloadFileName)
      : undefined
    const cmd = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ...(safeName
        ? { ResponseContentDisposition: `attachment; filename="${safeName}"` }
        : {}),
      ...(opts?.contentType ? { ResponseContentType: opts.contentType } : {}),
    })
    try {
      const url = await getSignedUrl(this.client, cmd, { expiresIn: expiresInSeconds })
      return { url, expiresInSeconds }
    } catch {
      throw new StorageUnavailableError('Failed to generate signed download URL')
    }
  }
}
