'use client'

import { FormEvent, Suspense, useEffect, useState } from 'react'
import Link from 'next/link'
import { useSession, signIn } from 'next-auth/react'
import { useSearchParams } from 'next/navigation'
import { btnPrimary, btnSecondary, inputClass } from '@/frontend/ui'

function InviteAcceptForm() {
  const { data: session, status } = useSession()
  const search = useSearchParams()
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [ok, setOk] = useState<{ organization_id: string; role: string } | null>(null)

  useEffect(() => {
    const fromQuery = search.get('token')
    if (fromQuery) setToken(fromQuery)
  }, [search])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (!token.trim()) {
      setError('Paste the invite token you were given.')
      return
    }
    setBusy(true)
    setError(null)
    setOk(null)
    try {
      const res = await fetch('/api/org/invites/accept', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: token.trim() }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setError(data?.error?.message ?? `Unable to accept invite (${res.status})`)
        return
      }
      setOk({
        organization_id: data.organization_id,
        role: data.role,
      })
    } catch {
      setError('Network error while accepting invite.')
    } finally {
      setBusy(false)
    }
  }

  if (status === 'loading') {
    return <p className="text-sm text-ink-muted">Checking session…</p>
  }

  if (status !== 'authenticated' || !session?.user) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-ink-secondary">
          Sign in with the email address the invite was sent to, then accept the token.
        </p>
        <button type="button" className={btnPrimary} onClick={() => void signIn()}>
          Sign in to accept
        </button>
      </div>
    )
  }

  if (ok) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-pine">
          You joined the organisation as <strong>{ok.role}</strong>.
        </p>
        <p className="text-xs text-ink-muted">Organisation id: {ok.organization_id}</p>
        <Link href="/#business/team" className={btnPrimary}>
          Open Team &amp; org
        </Link>
      </div>
    )
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <p className="text-sm text-ink-secondary">
        Signed in as <strong>{session.user.email}</strong>. The invite email must match this address.
      </p>
      <label className="block text-xs text-ink-muted">
        <span className="mb-1 block">Invite token</span>
        <input
          value={token}
          onChange={(e) => setToken(e.target.value)}
          className={inputClass}
          placeholder="Paste one-time invite token"
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      {error && <p className="text-sm text-[var(--nx-danger)]">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy || !token.trim()} className={btnPrimary}>
          {busy ? 'Accepting…' : 'Accept invite'}
        </button>
        <Link href="/" className={btnSecondary}>
          Cancel
        </Link>
      </div>
    </form>
  )
}

export default function InvitePage() {
  return (
    <div className="min-h-screen bg-paper text-ink">
      <main className="mx-auto w-full max-w-lg px-4 py-16 sm:px-6">
        <p className="nx-kicker">Nunexa</p>
        <h1 className="mt-1 font-display text-4xl tracking-tight">Accept invite</h1>
        <p className="mt-2 text-sm text-ink-secondary">
          Use the one-time token from your organisation admin. Email delivery is not configured yet —
          tokens are shared out-of-band.
        </p>
        <div className="mt-8 rounded-[28px] border border-ink/10 bg-card p-6 shadow-sheet">
          <Suspense fallback={<p className="text-sm text-ink-muted">Loading…</p>}>
            <InviteAcceptForm />
          </Suspense>
        </div>
      </main>
    </div>
  )
}
