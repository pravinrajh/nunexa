type CookieEntry = { name: string; value: string; options?: Record<string, unknown> }

let currentCookies = new Map<string, string>()
export const setCookiesOut: CookieEntry[] = []

export function setRequestCookies(entries: Record<string, string | undefined>) {
  currentCookies = new Map()
  setCookiesOut.length = 0
  for (const [k, v] of Object.entries(entries)) {
    if (v !== undefined) currentCookies.set(k, v)
  }
}

export async function cookies() {
  return {
    get(name: string) {
      const val = currentCookies.get(name)
      return val === undefined ? undefined : { name, value: val }
    },
    set(name: string, value: string, options?: Record<string, unknown>) {
      currentCookies.set(name, value)
      setCookiesOut.push({ name, value, options })
    },
  }
}
