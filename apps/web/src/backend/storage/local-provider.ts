import { createHash, randomUUID } from 'crypto'
import { createReadStream, createWriteStream } from 'fs'
import { access, mkdir, rename, rmdir, stat, unlink, readdir } from 'fs/promises'
import path from 'path'
import { Readable } from 'stream'
import { pipeline } from 'stream/promises'
import {
  InvalidStorageKeyError,
  StorageObjectNotFoundError,
  normalizeStorageKey,
} from '@/backend/storage/keys'
import type {
  SignedDownloadUrl,
  StorageGetStreamResult,
  StorageObjectMetadata,
  StorageProvider,
  StoragePutOptions,
} from '@/backend/storage/types'

export function resolveLocalUploadRoot(overrideDir?: string): string {
  const raw = overrideDir ?? process.env.LOCAL_UPLOAD_DIR ?? './.tmp/uploads'
  if (path.isAbsolute(raw)) return path.resolve(raw)
  if (
    process.cwd().endsWith(`${path.sep}apps${path.sep}web`) ||
    process.cwd().endsWith('/apps/web')
  ) {
    return path.resolve(process.cwd(), '../..', raw)
  }
  return path.resolve(process.cwd(), raw)
}

export class LocalStorageProvider implements StorageProvider {
  readonly kind = 'local' as const
  private readonly rootDir: string

  constructor(rootDir?: string) {
    this.rootDir = path.resolve(rootDir ?? resolveLocalUploadRoot())
  }

  get root(): string {
    return this.rootDir
  }

  resolvePath(rawKey: string): string {
    const key = normalizeStorageKey(rawKey)
    const full = path.resolve(this.rootDir, key)
    const rel = path.relative(this.rootDir, full)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new InvalidStorageKeyError('Storage key escapes upload root')
    }
    return full
  }

  async putObject(opts: StoragePutOptions): Promise<StorageObjectMetadata> {
    const key = normalizeStorageKey(opts.key)
    const dest = this.resolvePath(key)
    const dir = path.dirname(dest)
    await mkdir(dir, { recursive: true })

    const tmpPath = path.join(dir, `.tmp-${randomUUID()}`)
    const hash = createHash('sha256')
    let bytesWritten = 0

    try {
      if (Buffer.isBuffer(opts.body) || opts.body instanceof Uint8Array) {
        const buf = Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(opts.body)
        hash.update(buf)
        bytesWritten = buf.length
        const ws = createWriteStream(tmpPath, { flags: 'wx', mode: 0o600 })
        await pipeline(Readable.from([buf]), ws)
      } else {
        const src = opts.body
        const ws = createWriteStream(tmpPath, { flags: 'wx', mode: 0o600 })
        src.on('data', (chunk: Buffer | string) => {
          const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
          bytesWritten += b.length
          hash.update(b)
        })
        await pipeline(src, ws)
      }
      await rename(tmpPath, dest)
    } catch (err) {
      await unlink(tmpPath).catch(() => {})
      throw err
    }

    const info = await stat(dest)
    return {
      key,
      contentLength: info.size || bytesWritten,
      contentType: opts.contentType,
      sha256: opts.sha256 ?? hash.digest('hex'),
      lastModified: info.mtime,
      provider: 'local',
    }
  }

  async headObject(rawKey: string): Promise<StorageObjectMetadata | null> {
    const key = normalizeStorageKey(rawKey)
    const full = this.resolvePath(key)
    try {
      const info = await stat(full)
      if (!info.isFile()) return null
      return {
        key,
        contentLength: info.size,
        lastModified: info.mtime,
        provider: 'local',
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw err
    }
  }

  async exists(rawKey: string): Promise<boolean> {
    const key = normalizeStorageKey(rawKey)
    const full = this.resolvePath(key)
    try {
      await access(full)
      const info = await stat(full)
      return info.isFile()
    } catch {
      return false
    }
  }

  async getObjectStream(rawKey: string): Promise<StorageGetStreamResult> {
    const meta = await this.headObject(rawKey)
    if (!meta) {
      throw new StorageObjectNotFoundError()
    }
    const full = this.resolvePath(meta.key)
    return {
      stream: createReadStream(full),
      metadata: meta,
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
    const full = this.resolvePath(key)
    let deleted = false
    try {
      await unlink(full)
      deleted = true
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err
      }
    }

    // Prune empty parent directories up to rootDir (never rootDir itself)
    let cur = path.dirname(full)
    while (cur !== this.rootDir && cur.startsWith(this.rootDir + path.sep)) {
      try {
        const entries = await readdir(cur)
        if (entries.length > 0) break
        await rmdir(cur)
        cur = path.dirname(cur)
      } catch {
        break
      }
    }
    return deleted
  }

  async getSignedDownloadUrl(): Promise<SignedDownloadUrl | null> {
    // Local files are served privately through authenticated API routes, never direct URLs.
    return null
  }
}
