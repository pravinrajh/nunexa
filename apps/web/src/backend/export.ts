/** Build export payloads from extracted JSON (selected fields only). */

export function toCsv(data: Record<string, unknown>): string {
  const keys = Object.keys(data).filter((k) => k !== '_confidence')
  const esc = (v: unknown) => {
    const s = v == null ? '' : String(v)
    if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`
    return s
  }
  return `${keys.join(',')}\n${keys.map((k) => esc(data[k])).join(',')}\n`
}

export function toJson(data: Record<string, unknown>): string {
  const { _confidence: _, ...rest } = data
  return JSON.stringify(rest, null, 2)
}
