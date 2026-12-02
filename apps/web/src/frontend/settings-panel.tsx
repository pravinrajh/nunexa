'use client'

import { useCallback, useEffect, useState } from 'react'

type ApiKeyRow = {
  id: string
  name: string | null
  key_hint: string
  status: string
  created_at: string
  last_used_at: string | null
}

type WebhookRow = {
  id: string
  url: string
  events: string[]
  status: string
  has_secret: boolean
  last_response_code: number | null
}

export function SettingsPanel({ email }: { email?: string | null }) {
  const [keys, setKeys] = useState<ApiKeyRow[]>([])
  const [hooks, setHooks] = useState<WebhookRow[]>([])
  const [deliveries, setDeliveries] = useState<
    Array<{ id: string; job_id: string; status: string; attempt: number; response_code: number | null; created_at: string }>
  >([])
  const [newKeyName, setNewKeyName] = useState('')
  const [revealedKey, setRevealedKey] = useState<string | null>(null)
  const [hookUrl, setHookUrl] = useState('https://webhook.site/your-uuid')
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null)
  const [usage, setUsage] = useState<unknown>(null)
  const [billing, setBilling] = useState<{
    quota?: {
      plan_code: string
      mode: string
      free_used?: number
      free_limit?: number
      pages_remaining?: number
      checkout_required?: boolean
    }
    subscription?: {
      plan_code: string
      plan_name: string
      pages_remaining: number
      period_end: string | null
    } | null
    plans?: Array<{ code: string; name: string; price_inr: number; pages_granted: number }>
    ledger?: { jobs: number; billable_pages: number; cost_inr_estimate: number }
    test_mode?: boolean
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setError(null)
    const [k, w, u, b, d] = await Promise.all([
      fetch('/api/v1/api-keys'),
      fetch('/api/v1/webhooks'),
      fetch('/api/v1/usage'),
      fetch('/api/billing/status'),
      fetch('/api/v1/webhooks/deliveries'),
    ])
    if (k.ok) {
      const data = await k.json()
      setKeys(data.api_keys ?? [])
    }
    if (w.ok) {
      const data = await w.json()
      setHooks(data.webhooks ?? [])
    }
    if (u.ok) {
      const data = await u.json()
      setUsage(data.usage)
    }
    if (b.ok) {
      setBilling(await b.json())
    }
    if (d.ok) {
      const data = await d.json()
      setDeliveries(data.deliveries ?? [])
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  async function createKey() {
    setBusy(true)
    setError(null)
    setRevealedKey(null)
    try {
      const res = await fetch('/api/v1/api-keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newKeyName || 'default' }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Create key failed')
        return
      }
      setRevealedKey(data.api_key.api_key)
      setNewKeyName('')
      await load()
    } finally {
      setBusy(false)
    }
  }

  async function revokeKey(id: string) {
    if (!confirm('Revoke this API key?')) return
    setBusy(true)
    try {
      const res = await fetch(`/api/v1/api-keys/${id}`, { method: 'DELETE' })
      if (!res.ok) {
        const data = await res.json()
        setError(data?.error?.message ?? 'Revoke failed')
        return
      }
      await load()
    } finally {
      setBusy(false)
    }
  }

  async function createHook() {
    setBusy(true)
    setError(null)
    setRevealedSecret(null)
    try {
      const res = await fetch('/api/v1/webhooks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: hookUrl }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Create webhook failed')
        return
      }
      setRevealedSecret(data.webhook.secret)
      await load()
    } finally {
      setBusy(false)
    }
  }

  async function deleteHook(id: string) {
    setBusy(true)
    try {
      await fetch(`/api/v1/webhooks/${id}`, { method: 'DELETE' })
      await load()
    } finally {
      setBusy(false)
    }
  }

  async function buyPlan(planCode: string) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/billing/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan_code: planCode }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Checkout failed')
        return
      }
      const checkout = data.checkout
      if (checkout.test_mode || !checkout.key_id) {
        const conf = await fetch('/api/billing/confirm', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ order_id: checkout.order_id }),
        })
        const confData = await conf.json()
        if (!conf.ok) {
          setError(confData?.error?.message ?? 'Test confirm failed')
          return
        }
        await load()
        return
      }
      // Real Razorpay Checkout.js path
      const script = document.createElement('script')
      script.src = 'https://checkout.razorpay.com/v1/checkout.js'
      script.onload = () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const Razorpay = (window as any).Razorpay
        const rzp = new Razorpay({
          key: checkout.key_id,
          amount: checkout.amount_paise,
          currency: checkout.currency,
          order_id: checkout.order_id,
          name: 'Nunexa',
          description: `${checkout.plan_name} — ${checkout.pages_granted} pages`,
          handler: async (response: {
            razorpay_order_id: string
            razorpay_payment_id: string
            razorpay_signature: string
          }) => {
            await fetch('/api/billing/confirm', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                order_id: response.razorpay_order_id,
                payment_id: response.razorpay_payment_id,
                signature: response.razorpay_signature,
              }),
            })
            await load()
          },
        })
        rzp.open()
      }
      document.body.appendChild(script)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-[28px] border border-ink/10 bg-card shadow-sheet p-6">
        <p className="text-xs uppercase tracking-[0.22em] text-gold">02 · Access</p>
        <h2 className="mt-1 font-display text-3xl tracking-tight">Get a key and connect your system</h2>
        <p className="mt-2 max-w-2xl text-sm text-ink/70">
          Signed in as {email}. Create a key, send files to <code className="rounded bg-paper px-1">/api/v1/extractions</code> with
          the published schema id, and optionally receive the JSON on a webhook you control.
        </p>
        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      </div>

      <div className="rounded-[28px] border border-ink/10 bg-card shadow-sheet p-6 space-y-3">
        <h3 className="font-display text-2xl">Pages for your account</h3>
        {billing?.test_mode && (
          <p className="text-xs text-amber-700">
            Test mode (no Razorpay keys) — Buy activates pages instantly for local QA.
          </p>
        )}
        {billing?.quota && (
          <p className="text-sm text-ink/70">
            Plan <code className="rounded bg-paper px-1">{billing.quota.plan_code}</code>
            {billing.quota.mode === 'paid_pages' && (
              <> · {billing.quota.pages_remaining} pages left</>
            )}
            {billing.quota.mode === 'free_lifetime' && (
              <>
                {' '}
                · free {billing.quota.free_used}/{billing.quota.free_limit}
                {billing.quota.checkout_required ? ' · upgrade required' : ''}
              </>
            )}
          </p>
        )}
        {billing?.subscription && (
          <p className="text-sm text-ink/70">
            Active {billing.subscription.plan_name}: {billing.subscription.pages_remaining} pages
            {billing.subscription.period_end
              ? ` · until ${new Date(billing.subscription.period_end).toLocaleDateString()}`
              : ''}
          </p>
        )}
        {billing?.ledger && (
          <p className="text-xs text-ink/50">
            Ledger: {billing.ledger.jobs} jobs · {billing.ledger.billable_pages} pages · ≈ ₹
            {Number(billing.ledger.cost_inr_estimate).toFixed(2)} estimated cost
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {(billing?.plans ?? []).map((p) => (
            <button
              key={p.code}
              type="button"
              disabled={busy}
              onClick={() => buyPlan(p.code)}
              className="rounded-full border border-ink/15 bg-paper px-4 py-2 text-sm hover:border-gold disabled:opacity-60"
            >
              Buy {p.name} — ₹{p.price_inr} / {p.pages_granted} pages
            </button>
          ))}
        </div>
      </div>

      <div className="rounded-[28px] border border-ink/10 bg-card shadow-sheet p-6 space-y-3">
        <h3 className="font-display text-2xl">API key</h3>
        <p className="text-sm text-ink/65">
          Shown once. Put it on your server as <code className="rounded bg-paper px-1 text-xs">Authorization: Bearer …</code>.
          Do not ship it in a browser app.
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            value={newKeyName}
            onChange={(e) => setNewKeyName(e.target.value)}
            placeholder="Key name"
            className="rounded-full border border-ink/15 bg-paper px-4 py-2 text-sm"
          />
          <button
            type="button"
            disabled={busy}
            onClick={createKey}
            className="rounded-full bg-ink px-4 py-2 text-sm text-paper disabled:opacity-60"
          >
            Create key
          </button>
        </div>
        {revealedKey && (
          <pre className="overflow-auto rounded-lg bg-amber-50 p-3 text-xs text-amber-900 border border-amber-200">
            {revealedKey}
          </pre>
        )}
        <ul className="space-y-1 text-sm">
          {keys.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {k.name || 'unnamed'} · <code className="text-xs">{k.key_hint}</code> · {k.status}
              </span>
              {k.status === 'active' && (
                <button type="button" className="text-xs text-red-600" onClick={() => revokeKey(k.id)}>
                  Revoke
                </button>
              )}
            </li>
          ))}
          {keys.length === 0 && <li className="text-xs text-ink/50">No keys yet.</li>}
        </ul>
      </div>

      <div className="rounded-[28px] border border-ink/10 bg-card shadow-sheet p-6 space-y-3">
        <h3 className="font-display text-2xl">Where results should arrive</h3>
        <p className="text-xs text-ink/50">
          HMAC: <code>X-Signature = sha256(HMAC(secret, timestamp + &quot;.&quot; + body))</code>. Failed
          deliveries retry up to 3 times with backoff.
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            value={hookUrl}
            onChange={(e) => setHookUrl(e.target.value)}
            className="min-w-[280px] flex-1 rounded-full border border-ink/15 bg-paper px-4 py-2 text-sm"
            placeholder="https://webhook.site/…"
          />
          <button
            type="button"
            disabled={busy}
            onClick={createHook}
            className="rounded-full bg-ink px-4 py-2 text-sm text-paper disabled:opacity-60"
          >
            Add webhook
          </button>
        </div>
        {revealedSecret && (
          <pre className="overflow-auto rounded-lg bg-amber-50 p-3 text-xs text-amber-900 border border-amber-200">
            secret: {revealedSecret}
          </pre>
        )}
        <ul className="space-y-1 text-sm">
          {hooks.map((h) => (
            <li key={h.id} className="flex flex-wrap items-center justify-between gap-2">
              <span className="truncate">
                {h.url}
                {h.last_response_code != null ? ` · last HTTP ${h.last_response_code}` : ''}
              </span>
              <button type="button" className="text-xs text-red-600" onClick={() => deleteHook(h.id)}>
                Delete
              </button>
            </li>
          ))}
        </ul>
        {deliveries.length > 0 && (
          <div className="mt-4">
            <h4 className="text-sm font-medium">Recent deliveries</h4>
            <ul className="mt-2 max-h-40 overflow-auto space-y-1 text-xs text-ink/60">
              {deliveries.slice(0, 15).map((row) => (
                <li key={row.id}>
                  {row.status} · attempt {row.attempt}
                  {row.response_code != null ? ` · HTTP ${row.response_code}` : ''} · job {row.job_id.slice(0, 8)}…
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <div className="rounded-[28px] border border-ink/10 bg-card shadow-sheet p-6 space-y-3">
        <h3 className="font-display text-2xl">Usage by schema</h3>
        <pre className="max-h-48 overflow-auto rounded-2xl bg-paper p-3 text-xs">
          {usage ? JSON.stringify(usage, null, 2) : 'No usage yet.'}
        </pre>
      </div>

      <div className="rounded-[28px] border border-ink/10 bg-card shadow-sheet p-6 space-y-2">
        <h3 className="font-display text-2xl">Paste this into your system</h3>
        <pre className="overflow-auto rounded-2xl bg-ink p-4 text-[11px] leading-relaxed text-paper whitespace-pre-wrap">{`# 1) Create a key above, copy the schema id, then:
export NUNEXA_KEY='nx_live_…'
export TEMPLATE_ID='…'   # from Templates tab or GET /api/v1/templates

# 2) Extract (202 → poll)
curl -s -X POST http://localhost:3000/api/v1/extractions \\
  -H "Authorization: Bearer $NUNEXA_KEY" \\
  -F file=@invoice.pdf \\
  -F template_id=$TEMPLATE_ID

curl -s http://localhost:3000/api/v1/extractions/JOB_ID \\
  -H "Authorization: Bearer $NUNEXA_KEY"

# 3) Export
curl -sL "http://localhost:3000/api/v1/extractions/JOB_ID/export?format=csv" \\
  -H "Authorization: Bearer $NUNEXA_KEY" -o out.csv

# Revoked key → 401
`}</pre>
      </div>
    </div>
  )
}
