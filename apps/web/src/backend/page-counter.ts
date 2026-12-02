import { sniffFileKind } from '@/backend/file-sniff'

export type CaptureSource = 'upload' | 'camera' | 'api'

const MAX_SCANNED_TIFF_FRAMES = 1000
const MAX_SCANNED_PDF_PAGES = 5000

/**
 * Normalize explicit capture source metadata without ever inferring from filenames or storage paths.
 */
export function normalizeCaptureSource(
  raw: unknown,
  channel: 'b2c' | 'b2b' = 'b2c',
  mimeType?: string,
): CaptureSource {
  if (typeof raw === 'string') {
    const cleaned = raw.trim().toLowerCase()
    if (cleaned === 'camera' || cleaned === 'camera_capture') {
      // PDFs are documents, not direct camera image captures; only image/* uses camera multiplier
      if (mimeType && mimeType === 'application/pdf') {
        return channel === 'b2b' ? 'api' : 'upload'
      }
      return 'camera'
    }
    if (cleaned === 'api') return 'api'
    if (cleaned === 'upload' || cleaned === 'file_upload' || cleaned === '') {
      return channel === 'b2b' ? 'api' : 'upload'
    }
    throw Object.assign(
      new Error(`Invalid capture_source "${raw}". Expected "upload", "camera", or "api".`),
      { code: 'VALIDATION' },
    )
  }
  return channel === 'b2b' ? 'api' : 'upload'
}

/**
 * Count TIFF IFD frames from raw file bytes safely without external native libraries.
 */
function countTiffFrames(buf: Buffer): number {
  if (buf.length < 8) return 1
  const littleEndian = buf[0] === 0x49 && buf[1] === 0x49
  const bigEndian = buf[0] === 0x4d && buf[1] === 0x4d
  if (!littleEndian && !bigEndian) return 1

  const readU16 = (off: number) => (littleEndian ? buf.readUInt16LE(off) : buf.readUInt16BE(off))
  const readU32 = (off: number) => (littleEndian ? buf.readUInt32LE(off) : buf.readUInt32BE(off))

  let offset = readU32(4)
  let frames = 0
  const visited = new Set<number>()

  while (offset > 0 && offset + 2 <= buf.length && frames < MAX_SCANNED_TIFF_FRAMES) {
    if (visited.has(offset)) break
    visited.add(offset)
    const entryCount = readU16(offset)
    const nextIfdPos = offset + 2 + entryCount * 12
    frames += 1
    if (nextIfdPos + 4 > buf.length) break
    offset = readU32(nextIfdPos)
  }

  return Math.max(1, frames)
}

/**
 * Count actual PDF pages from raw PDF bytes on the server (never trusting client-supplied page_count).
 *
 * Strategy:
 * 1. Inspects `/Type /Page` leaf dictionaries (excluding `/Type /Pages` internal nodes).
 * 2. Inspects `/Type /Pages ... /Count N` page-tree nodes and takes the root (maximum valid) `/Count`
 *    when greater than leaf matches (e.g. linearized / object-stream PDFs that still expose `/Pages /Count`).
 * 3. Worker Stage 1 (`PyMuPDF` `fitz`) performs a second authoritative check and reconciles any delta.
 */
export function countPdfPagesFromBuffer(buf: Buffer): number {
  if (buf.length < 12 || buf.subarray(0, 5).toString('utf8') !== '%PDF-') {
    throw Object.assign(new Error('Invalid PDF header'), { code: 'UNSUPPORTED_TYPE' })
  }

  // Latin1 preserves 1:1 byte positions without UTF-8 replacement distortion on binary streams
  const raw = buf.toString('latin1')

  // Reject encrypted password-protected PDFs early before reserving credits
  if (/\/Encrypt\s+\d+\s+\d+\s+R/.test(raw) || /\/Encrypt\s*<</.test(raw)) {
    throw Object.assign(new Error('Encrypted password-protected PDFs are not supported'), {
      code: 'UNSUPPORTED_TYPE',
    })
  }

  // 1) Count `/Type /Page` leaf objects (not `/Type /Pages`)
  const leafMatches = raw.match(/\/Type\s*\/Page(?![A-Za-z])/g)
  const leafCount = leafMatches ? leafMatches.length : 0

  // 2) Inspect `/Pages` dictionary `/Count <N>` entries (root `/Pages` holds total document page count)
  let maxPagesTreeCount = 0
  let sawExplicitZeroPageTree = false
  const pagesDictRe = /<<[\s\S]{0,600}?\/Type\s*\/Pages(?![A-Za-z])[\s\S]{0,600}?>>/g
  let match: RegExpExecArray | null
  while ((match = pagesDictRe.exec(raw)) !== null) {
    const dictText = match[0]
    const countMatch = dictText.match(/\/Count\s+(\d{1,6})\b/)
    if (countMatch) {
      const n = parseInt(countMatch[1], 10)
      if (n === 0) sawExplicitZeroPageTree = true
      if (Number.isFinite(n) && n > maxPagesTreeCount && n <= MAX_SCANNED_PDF_PAGES) {
        maxPagesTreeCount = n
      }
    }
  }

  const detected = Math.max(leafCount, maxPagesTreeCount)
  if (detected === 0 && sawExplicitZeroPageTree) {
    throw Object.assign(new Error('PDF contains 0 pages'), { code: 'UNSUPPORTED_TYPE' })
  }
  if (detected === 0) {
    return 1
  }

  return Math.min(detected, MAX_SCANNED_PDF_PAGES)
}

/**
 * Authoritatively inspect physical page count from server-received file bytes.
 */
export function inspectDocumentPages(buf: Buffer, mimeType?: string): {
  pageCount: number
  kind: 'pdf' | 'png' | 'jpeg' | 'webp' | 'tiff'
} {
  const kind = sniffFileKind(buf)
  if (kind === 'unknown') {
    throw Object.assign(
      new Error(`Unsupported or corrupt document (${mimeType || 'unknown'})`),
      { code: 'UNSUPPORTED_TYPE' },
    )
  }
  if (kind === 'pdf') {
    return { kind, pageCount: countPdfPagesFromBuffer(buf) }
  }
  if (kind === 'tiff') {
    return { kind, pageCount: countTiffFrames(buf) }
  }
  return { kind, pageCount: 1 }
}

/**
 * Compute billable pages using integer basis-point arithmetic (never IEEE-754 float multiplication).
 */
export function computeBillablePages(
  pageCount: number,
  captureSource: CaptureSource,
  cameraPageMultiplier = 1.5,
): number {
  const safePages = Math.max(1, Math.floor(pageCount))
  if (captureSource !== 'camera') {
    return safePages
  }
  const multiplierBps = Math.max(10000, Math.round(cameraPageMultiplier * 10000))
  return Math.max(1, Math.ceil((safePages * multiplierBps) / 10000))
}
