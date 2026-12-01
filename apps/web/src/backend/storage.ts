import { mkdir, writeFile } from 'fs/promises'
import path from 'path'
import { assertSniffedUpload } from '@/backend/file-sniff'

const MAX_BYTES = 10 * 1024 * 1024

const ALLOWED = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/tiff',
])

export function uploadRoot(): string {
  const raw = process.env.LOCAL_UPLOAD_DIR ?? './.tmp/uploads'
  return path.isAbsolute(raw) ? raw : path.resolve(process.cwd(), '../..', raw)
}

/** When Next cwd is apps/web, resolve to nunexa/.tmp/uploads */
export function resolveUploadRoot(): string {
  const raw = process.env.LOCAL_UPLOAD_DIR ?? './.tmp/uploads'
  if (path.isAbsolute(raw)) return raw
  // Prefer monorepo root (nunexa/) over apps/web
  const fromWeb = path.resolve(process.cwd(), '../../', raw)
  const fromRoot = path.resolve(process.cwd(), raw)
  // If we're in apps/web, ../../.tmp/uploads is correct
  if (process.cwd().endsWith(`${path.sep}apps${path.sep}web`) || process.cwd().endsWith('/apps/web')) {
    return fromWeb
  }
  return fromRoot
}

export function assertAllowedFile(mime: string, size: number, bytes?: Buffer) {
  if (size > MAX_BYTES) {
    const err = new Error(`Max file size is ${MAX_BYTES / 1024 / 1024} MB`)
    ;(err as Error & { code: string }).code = 'FILE_TOO_LARGE'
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

export async function saveUpload(
  jobId: string,
  fileName: string,
  data: Buffer,
): Promise<string> {
  const root = resolveUploadRoot()
  const dir = path.join(root, jobId)
  await mkdir(dir, { recursive: true })
  const safe = fileName.replace(/[^a-zA-Z0-9._-]/g, '_')
  const full = path.join(dir, safe)
  await writeFile(full, data)
  // storageKey relative to upload root
  return path.join(jobId, safe)
}
