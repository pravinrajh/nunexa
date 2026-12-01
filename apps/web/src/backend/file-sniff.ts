/** Magic-byte sniffing — do not trust client Content-Type alone. */

export type SniffedKind = 'pdf' | 'png' | 'jpeg' | 'webp' | 'tiff' | 'unknown'

export function sniffFileKind(buf: Buffer): SniffedKind {
  if (buf.length < 12) return 'unknown'
  // PDF
  if (buf.subarray(0, 5).toString('utf8') === '%PDF-') return 'pdf'
  // PNG
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return 'png'
  }
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg'
  // WEBP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp'
  }
  // TIFF little/big endian
  if (
    (buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00) ||
    (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0x00 && buf[3] === 0x2a)
  ) {
    return 'tiff'
  }
  return 'unknown'
}

const KIND_TO_MIME: Record<Exclude<SniffedKind, 'unknown'>, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  tiff: 'image/tiff',
}

export function assertSniffedUpload(buf: Buffer, claimedMime: string): string {
  const kind = sniffFileKind(buf)
  if (kind === 'unknown') {
    const err = new Error('File content does not look like PDF/PNG/JPEG/WEBP/TIFF')
    ;(err as Error & { code: string }).code = 'UNSUPPORTED_TYPE'
    throw err
  }
  const mime = KIND_TO_MIME[kind]
  const claimed = claimedMime === 'image/jpg' ? 'image/jpeg' : claimedMime
  // Allow empty/octet-stream claims if sniff succeeded
  if (
    claimed &&
    claimed !== 'application/octet-stream' &&
    claimed !== mime &&
    !(kind === 'jpeg' && claimed === 'image/jpg')
  ) {
    // Mismatch is suspicious but sniff wins if both are image-ish or pdf
    if (!(claimed.startsWith('image/') && mime.startsWith('image/'))) {
      const err = new Error(`Content-Type ${claimed} does not match file bytes (${mime})`)
      ;(err as Error & { code: string }).code = 'UNSUPPORTED_TYPE'
      throw err
    }
  }
  return mime
}
