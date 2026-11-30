'use client'

import { FormEvent, useState } from 'react'
import { signIn, signOut, useSession } from 'next-auth/react'

type Tab = 'extract' | 'templates' | 'settings'

export default function Home() {
  const { data: session, status } = useSession()

  if (status === 'loading') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-50">
        <p className="text-sm text-zinc-500">Loading Nunexa…</p>
      </div>
    )
  }

  if (!session) {
    return <AuthPage />
  }

  return <Dashboard session={session} />
}

function AuthPage() {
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
      }
    } catch {
      setError('Something went wrong')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-zinc-50 px-4">
      <div className="w-full max-w-md rounded-xl border border-zinc-200 bg-white p-8 shadow-sm">
        <div className="mb-6">
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">Nunexa</h1>
          <p className="mt-1 text-sm text-zinc-500">
            Extract structured data from invoices, KYC, and documents.
          </p>
        </div>

        <div className="mb-4 flex gap-2 text-sm">
          <button
            type="button"
            className={`rounded-md px-3 py-1.5 ${mode === 'signin' ? 'bg-zinc-900 text-white' : 'bg-zinc-100 text-zinc-700'}`}
            onClick={() => setMode('signin')}
          >
            Sign in
          </button>
          <button
            type="button"
            className={`rounded-md px-3 py-1.5 ${mode === 'signup' ? 'bg-zinc-900 text-white' : 'bg-zinc-100 text-zinc-700'}`}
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
                label="Organization"
                value={orgName}
                onChange={setOrgName}
                placeholder="Company name (optional)"
              />
            </>
          )}
          <Field
            label="Email"
            type="email"
            value={email}
            onChange={setEmail}
            placeholder="you@company.com"
            required
          />
          <Field
            label="Password"
            type="password"
            value={password}
            onChange={setPassword}
            placeholder={mode === 'signup' ? 'At least 8 characters' : 'Password'}
            required
          />
          {error && <p className="text-sm text-red-600">{error}</p>}
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-md bg-zinc-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-60"
          >
            {busy ? 'Please wait…' : mode === 'signup' ? 'Create account' : 'Sign in'}
          </button>
        </form>
      </div>
    </div>
  )
}

function Dashboard({
  session,
}: {
  session: {
    user?: {
      name?: string | null
      email?: string | null
      organizationName?: string
      role?: string
    }
  }
}) {
  const [tab, setTab] = useState<Tab>('extract')
  const user = session.user

  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-900">
      <header className="border-b border-zinc-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
          <div>
            <div className="text-xl font-semibold tracking-tight">Nunexa</div>
            <div className="text-xs text-zinc-500">
              {user?.organizationName ?? 'Organization'} · {user?.role ?? 'member'}
            </div>
          </div>
          <div className="flex items-center gap-3 text-sm">
            <span className="hidden text-zinc-600 sm:inline">{user?.email}</span>
            <button
              type="button"
              onClick={() => signOut({ callbackUrl: '/' })}
              className="rounded-md border border-zinc-200 px-3 py-1.5 hover:bg-zinc-50"
            >
              Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-6 py-8">
        <div className="mb-6 flex flex-wrap gap-2">
          <TabButton active={tab === 'extract'} onClick={() => setTab('extract')}>
            B2C Extract
          </TabButton>
          <TabButton active={tab === 'templates'} onClick={() => setTab('templates')}>
            B2B Templates
          </TabButton>
          <TabButton active={tab === 'settings'} onClick={() => setTab('settings')}>
            Settings
          </TabButton>
        </div>

        {tab === 'extract' && (
          <Panel
            title="Extract"
            body="Upload or capture a document, preview text, select fields, export CSV / Excel / DOC. Wired in P1–P2."
          />
        )}
        {tab === 'templates' && (
          <Panel
            title="Templates"
            body="Create Invoice, PO, Receipt, KYC templates for your org. API + webhooks in P3–P4."
          />
        )}
        {tab === 'settings' && (
          <Panel
            title="Settings"
            body={`Signed in as ${user?.email}. Org-scoped data isolation is active. API keys, retention, and billing come in later phases.`}
          />
        )}
      </main>
    </div>
  )
}

function Panel({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-6">
      <h2 className="text-lg font-medium">{title}</h2>
      <p className="mt-2 text-sm text-zinc-600">{body}</p>
      <p className="mt-4 text-xs font-medium text-amber-700">P0 shell · feature work starts P1</p>
    </div>
  )
}

function TabButton({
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
      className={`rounded-md px-3 py-1.5 text-sm font-medium ${
        active ? 'bg-zinc-900 text-white' : 'bg-white text-zinc-700 border border-zinc-200'
      }`}
    >
      {children}
    </button>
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
      <span className="mb-1 block text-zinc-700">{label}</span>
      <input
        type={type}
        value={value}
        required={required}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm outline-none focus:border-zinc-500"
      />
    </label>
  )
}
