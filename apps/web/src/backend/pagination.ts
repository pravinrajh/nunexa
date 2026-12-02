/** Cursor pagination helpers for list APIs (createdAt + id). */

export type CursorPage = {
  limit: number
  cursor: string | null
}

export function parseCursorPagination(
  searchParams: URLSearchParams,
  opts?: { defaultLimit?: number; maxLimit?: number },
): CursorPage {
  const defaultLimit = opts?.defaultLimit ?? 30
  const maxLimit = opts?.maxLimit ?? 100
  const rawLimit = Number(searchParams.get('limit') || searchParams.get('page_size') || defaultLimit)
  const limit = Number.isFinite(rawLimit)
    ? Math.min(maxLimit, Math.max(1, Math.floor(rawLimit)))
    : defaultLimit
  const cursor = searchParams.get('cursor') || searchParams.get('next_cursor') || null
  return { limit, cursor }
}

export function decodeCreatedAtCursor(cursor: string | null): { createdAt: Date; id: string } | null {
  if (!cursor) return null
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8')
    const [iso, id] = raw.split('|')
    if (!iso || !id) return null
    const createdAt = new Date(iso)
    if (Number.isNaN(createdAt.getTime())) return null
    return { createdAt, id }
  } catch {
    return null
  }
}

export function encodeCreatedAtCursor(createdAt: Date, id: string): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`, 'utf8').toString('base64url')
}

export function nextCursorFromRows<T extends { createdAt: Date; id: string }>(
  rows: T[],
  limit: number,
): string | null {
  if (rows.length < limit) return null
  const last = rows[rows.length - 1]
  return encodeCreatedAtCursor(last.createdAt, last.id)
}
