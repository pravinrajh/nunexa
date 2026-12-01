'use client'

import { FormEvent, useState } from 'react'
import { signIn, signOut, useSession } from 'next-auth/react'
import { ExtractPanel } from '@/frontend/extract-panel'
import { TemplatesPanel } from '@/frontend/templates-panel'
import { SettingsPanel } from '@/frontend/settings-panel'

type Surface = 'studio' | 'documents' | 'business'

export default function Home() {
  const { data: session, status } = useSession()
  const [surface, setSurface] = useState<Surface>('studio')
  const [authOpen, setAuthOpen] = useState(false)

  if (status === 'loading') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-paper text-ink">
        <p className="text-sm tracking-wide text-ink/60">Opening Nunexa…</p>
      </div>
    )
  }

  const signedIn = Boolean(session)

  return (
    <div className="min-h-screen text-ink">
      <header className="sticky top-0 z-20 border-b border-ink/10 bg-paper/85 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-4">
          <button type="button" onClick={() => setSurface('studio')} className="text-left">
            <div className="font-display text-2xl leading-none tracking-tight">Nunexa</div>
            <div className="mt-1 text-[11px] uppercase tracking-[0.22em] text-gold">Document studio</div>
          </button>
          <nav className="hidden items-center gap-1 rounded-full border border-ink/10 bg-card p-1 sm:flex">
            <NavButton active={surface === 'studio'} onClick={() => setSurface('studio')}>
              Studio
            </NavButton>
            <NavButton active={surface === 'documents'} onClick={() => setSurface('documents')}>
              Documents
            </NavButton>
            <NavButton active={surface === 'business'} onClick={() => setSurface('business')}>
              Business
            </NavButton>
          </nav>
          <div className="flex items-center gap-2 text-sm">
            {signedIn ? (
              <>
                <span className="hidden max-w-[180px] truncate text-ink/60 md:inline">
                  {session?.user?.email}
                </span>
                <button
                  type="button"
                  onClick={() => signOut({ callbackUrl: '/' })}
                  className="rounded-full border border-ink/15 px-3 py-1.5 hover:bg-card"
                >
                  Sign out
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setAuthOpen(true)}
                className="rounded-full bg-ink px-4 py-2 text-paper hover:bg-pine"
              >
                Sign in
              </button>
            )}
          </div>
        </div>
        <div className="flex gap-2 overflow-auto px-5 pb-3 sm:hidden">
          <NavButton active={surface === 'studio'} onClick={() => setSurface('studio')}>
            Studio
          </NavButton>
          <NavButton active={surface === 'documents'} onClick={() => setSurface('documents')}>
            Documents
          </NavButton>
          <NavButton active={surface === 'business'} onClick={() => setSurface('business')}>
            Business
          </NavButton>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-5 py-8">
        {surface === 'studio' && (
          <>
            <StudioHero signedIn={signedIn} onSignIn={() => setAuthOpen(true)} />
            <ExtractPanel view="studio" />
          </>
        )}
        {surface === 'documents' &&
          (signedIn ? (
            <ExtractPanel view="library" />
          ) : (
            <Gate
              title="Your extracted documents live here."
              body="Guest tries are not kept on an account. Sign in and every result — invoice, receipt, purchase order, KYC — stays after the original file is deleted."
              onSignIn={() => setAuthOpen(true)}
            />
          ))}
        {surface === 'business' &&
          (signedIn ? (
            <BusinessDesk email={session?.user?.email} />
          ) : (
            <Gate
              title="Connect Nunexa to your own system."
              body="Store a schema for each document your company receives, create a key, and post files from your ERP, portal, or app. Sign in to configure it."
              onSignIn={() => setAuthOpen(true)}
            />
          ))}
      </main>

      {authOpen && <AuthDialog onClose={() => setAuthOpen(false)} />}
    </div>
  )
}

function StudioHero({ signedIn, onSignIn }: { signedIn: boolean; onSignIn: () => void }) {
  return (
    <section className="mb-8 text-center">
      <p className="text-xs uppercase tracking-[0.28em] text-gold">For people, not dashboards</p>
      <h1 className="mx-auto mt-3 max-w-3xl font-display text-4xl leading-[1.05] tracking-tight sm:text-6xl">
        Drop a document. Keep the fields.
      </h1>
      <p className="mx-auto mt-4 max-w-xl text-base text-ink/70">
        GST invoices, receipts, purchase orders, and KYC pages. Nunexa reads the file, you tick the
        fields, then you download Excel, CSV, or Word.
      </p>
      {!signedIn && (
        <p className="mt-4 text-sm text-ink/60">
          One free try as a guest.{' '}
          <button type="button" onClick={onSignIn} className="underline decoration-gold underline-offset-4">
            Create an account
          </button>{' '}
          for seven free extracts and a document shelf.
        </p>
      )}
    </section>
  )
}

function BusinessDesk({ email }: { email?: string | null }) {
  return (
    <div className="space-y-8">
      <section className="overflow-hidden rounded-[28px] bg-ink text-paper shadow-sheet">
        <div className="grid gap-8 p-8 md:grid-cols-[1.2fr_0.8fr] md:p-10">
          <div>
            <p className="text-xs uppercase tracking-[0.28em] text-[#e7d3ae]">For companies</p>
            <h1 className="mt-3 font-display text-4xl leading-tight tracking-tight sm:text-5xl">
              Store each document type. Then point your system at it.
            </h1>
            <p className="mt-4 max-w-xl text-sm leading-relaxed text-paper/75">
              A schema is the contract: invoice, purchase order, receipt, or KYC. Publish it once.
              Your app sends the file with an API key. Nunexa returns JSON, or pushes it to your webhook.
            </p>
          </div>
          <ol className="space-y-3 text-sm">
            {[
              ['01', 'Save a schema', 'Name the fields your system already expects.'],
              ['02', 'Publish it', 'A published version does not change under a live integration.'],
              ['03', 'Create a key', 'Shown once. Your server sends it as a Bearer token.'],
              ['04', 'Receive the result', 'Poll the job, or let a signed webhook land in your app.'],
            ].map(([n, title, body]) => (
              <li key={n} className="flex gap-3 rounded-2xl bg-white/5 px-4 py-3">
                <span className="font-display text-lg text-[#e7d3ae]">{n}</span>
                <span>
                  <span className="block font-medium">{title}</span>
                  <span className="text-paper/65">{body}</span>
                </span>
              </li>
            ))}
          </ol>
        </div>
      </section>
      <TemplatesPanel />
      <SettingsPanel email={email} />
    </div>
  )
}

function Gate({
  title,
  body,
  onSignIn,
}: {
  title: string
  body: string
  onSignIn: () => void
}) {
  return (
    <section className="mx-auto max-w-xl rounded-[28px] border border-ink/10 bg-card px-8 py-12 text-center shadow-sheet">
      <h1 className="font-display text-4xl tracking-tight">{title}</h1>
      <p className="mt-4 text-sm leading-relaxed text-ink/70">{body}</p>
      <button
        type="button"
        onClick={onSignIn}
        className="mt-6 rounded-full bg-ink px-5 py-2.5 text-sm text-paper hover:bg-pine"
      >
        Sign in to continue
      </button>
    </section>
  )
}

function NavButton({
  active,
  onClick,
  children,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-full px-4 py-1.5 text-sm ${
        active ? 'bg-ink text-paper' : 'text-ink/70 hover:bg-ink/5'
      }`}
    >
      {children}
    </button>
  )
}

function AuthDialog({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [orgName, setOrgName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      if (mode === 'signup') {
        const res = await fetch('/api/auth/signup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, name, orgName: orgName || undefined }),
        })
        const data = await res.json()
        if (!res.ok) {
          setError(data?.error?.message ?? 'Signup failed')
          return
        }
      }

      const result = await signIn('credentials', {
        email,
        password,
        redirect: false,
      })
      if (result?.error) {
        setError(mode === 'signup' ? 'Account created but sign-in failed' : 'Invalid email or password')
        return
      }
      onClose()
    } catch {
      setError('Something went wrong')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink/45 px-4" onClick={onClose}>
      <div
        className="w-full max-w-md rounded-[28px] border border-ink/10 bg-card p-8 shadow-sheet"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-6 flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-3xl tracking-tight">
              {mode === 'signup' ? 'Open an account' : 'Welcome back'}
            </h2>
            <p className="mt-1 text-sm text-ink/60">Same login for the studio and the business desk.</p>
          </div>
          <button type="button" onClick={onClose} className="text-sm text-ink/50 hover:text-ink">
            Close
          </button>
        </div>
        <div className="mb-4 flex gap-2 text-sm">
          <button
            type="button"
            className={`rounded-full px-3 py-1.5 ${mode === 'signin' ? 'bg-ink text-paper' : 'bg-paper text-ink'}`}
            onClick={() => setMode('signin')}
          >
            Sign in
          </button>
          <button
            type="button"
            className={`rounded-full px-3 py-1.5 ${mode === 'signup' ? 'bg-ink text-paper' : 'bg-paper text-ink'}`}
            onClick={() => setMode('signup')}
          >
            Sign up
          </button>
        </div>
        <form onSubmit={onSubmit} className="space-y-3">
          {mode === 'signup' && (
            <>
              <Field label="Name" value={name} onChange={setName} placeholder="Your name" />
              <Field
                label="Company"
                value={orgName}
                onChange={setOrgName}
                placeholder="Optional — used on the business desk"
              />
            </>
          )}
          <Field label="Email" type="email" value={email} onChange={setEmail} placeholder="you@company.com" required />
          <Field
            label="Password"
            type="password"
            value={password}
            onChange={setPassword}
            placeholder={mode === 'signup' ? 'At least 8 characters' : 'Password'}
            required
          />
          {error && <p className="text-sm text-red-700">{error}</p>}
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-full bg-ink px-4 py-2.5 text-sm text-paper hover:bg-pine disabled:opacity-60"
          >
            {busy ? 'Please wait…' : mode === 'signup' ? 'Create account' : 'Sign in'}
          </button>
        </form>
      </div>
    </div>
  )
}

function Field({
  label,
  value,
  onChange,
  type = 'text',
  placeholder,
  required,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  type?: string
  placeholder?: string
  required?: boolean
}) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-ink/70">{label}</span>
      <input
        type={type}
        value={value}
        required={required}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-2xl border border-ink/15 bg-paper px-3 py-2 text-sm outline-none focus:border-gold"
      />
    </label>
  )
}
