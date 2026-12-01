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
  const [newKeyName, setNewKeyName] = useState('')
  const [revealedKey, setRevealedKey] = useState<string | null>(null)
  const [hookUrl, setHookUrl] = useState('https://webhook.site/your-uuid')
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null)
  const [usage, setUsage] = useState<unknown>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setError(null)
    const [k, w, u] = await Promise.all([
      fetch('/api/v1/api-keys'),
      fetch('/api/v1/webhooks'),
      fetch('/api/v1/usage'),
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

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-zinc-200 bg-white p-6">
        <h2 className="text-lg font-medium">Settings</h2>
        <p className="mt-1 text-sm text-zinc-600">
          Signed in as {email}. Manage API keys, webhooks, and usage for the public{' '}
          <code className="rounded bg-zinc-100 px-1 text-xs">/api/v1</code> API.
        </p>
        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      </div>

      <div className="rounded-xl border border-zinc-200 bg-white p-6 space-y-3">
        <h3 className="font-medium">API keys</h3>
        <p className="text-xs text-zinc-500">Secret shown once on create. Use as Bearer token.</p>
        <div className="flex flex-wrap gap-2">
          <input
            value={newKeyName}
            onChange={(e) => setNewKeyName(e.target.value)}
            placeholder="Key name"
            className="rounded-md border border-zinc-300 px-3 py-2 text-sm"
          />
          <button
            type="button"
            disabled={busy}
            onClick={createKey}
            className="rounded-md bg-zinc-900 px-3 py-2 text-sm text-white disabled:opacity-60"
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
          {keys.length === 0 && <li className="text-xs text-zinc-500">No keys yet.</li>}
        </ul>
      </div>

      <div className="rounded-xl border border-zinc-200 bg-white p-6 space-y-3">
        <h3 className="font-medium">Webhooks</h3>
        <p className="text-xs text-zinc-500">
          HMAC: <code>X-Signature = sha256(HMAC(secret, timestamp + &quot;.&quot; + body))</code>
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            value={hookUrl}
            onChange={(e) => setHookUrl(e.target.value)}
            className="min-w-[280px] flex-1 rounded-md border border-zinc-300 px-3 py-2 text-sm"
            placeholder="https://webhook.site/…"
          />
          <button
            type="button"
            disabled={busy}
            onClick={createHook}
            className="rounded-md bg-zinc-900 px-3 py-2 text-sm text-white disabled:opacity-60"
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
      </div>

      <div className="rounded-xl border border-zinc-200 bg-white p-6 space-y-3">
        <h3 className="font-medium">Usage (by template)</h3>
        <pre className="max-h-48 overflow-auto rounded-lg bg-zinc-50 p-3 text-xs">
          {usage ? JSON.stringify(usage, null, 2) : 'No usage yet.'}
        </pre>
      </div>

      <div className="rounded-xl border border-zinc-200 bg-white p-6 space-y-2">
        <h3 className="font-medium">curl quickstart</h3>
        <pre className="overflow-auto rounded-lg bg-zinc-950 p-4 text-[11px] leading-relaxed text-zinc-100 whitespace-pre-wrap">{`# 1) Create key in Settings, then:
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
