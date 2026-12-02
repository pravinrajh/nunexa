import type { Readable } from 'stream'

export type StorageProviderKind = 'local' | 's3' | 'r2'

export interface StorageObjectMetadata {
  key: string
  contentLength: number
  contentType?: string
  etag?: string
  sha256?: string
  lastModified?: Date
  provider: StorageProviderKind
}

export interface StoragePutOptions {
  key: string
  body: Buffer | Uint8Array | Readable
  contentType: string
  contentLength?: number
  sha256?: string
  metadata?: Record<string, string>
}

export interface StorageGetStreamResult {
  stream: Readable
  metadata: StorageObjectMetadata
}

export interface SignedUrlOptions {
  expiresInSeconds?: number
  downloadFileName?: string
  contentType?: string
}

export interface SignedDownloadUrl {
  url: string
  expiresInSeconds: number
}

export interface StorageProvider {
  readonly kind: StorageProviderKind
  putObject(opts: StoragePutOptions): Promise<StorageObjectMetadata>
  getObjectBuffer(key: string): Promise<Buffer>
  getObjectStream(key: string): Promise<StorageGetStreamResult>
  headObject(key: string): Promise<StorageObjectMetadata | null>
  exists(key: string): Promise<boolean>
  deleteObject(key: string): Promise<boolean>
  getSignedDownloadUrl(key: string, opts?: SignedUrlOptions): Promise<SignedDownloadUrl | null>
}
