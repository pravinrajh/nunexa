export interface TestSession {
  user: {
    id: string
    email?: string
    name?: string
    organizationId: string
    role: string
    organizationName?: string
  }
}

let activeSession: TestSession | null = null

export function setActiveSession(session: TestSession | null) {
  activeSession = session
}

export async function getServerSession() {
  return activeSession
}

export default function NextAuth(_options?: unknown) {
  return async function mockNextAuthHandler(_req: unknown, _ctx: unknown) {
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
}
