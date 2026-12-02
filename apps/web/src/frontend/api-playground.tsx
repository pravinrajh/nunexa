'use client'

import { useState } from 'react'
import { btnPrimary, btnSecondary, inputClass } from './ui'

type PlayEndpoint = {
  id: string
  label: string
  method: 'GET'
  path: string
  note: string
}

const ENDPOINTS: PlayEndpoint[] = [
  {
    id: 'templates',
    label: 'List templates',
    method: 'GET',
    path: '/api/v1/templates',
    note: 'Schemas available to the current org.',
  },
  {
    id: 'extractions',
    label: 'List extractions',
    method: 'GET',
    path: '/api/v1/extractions?limit=5',
    note: 'Recent jobs — no file bytes returned.',
  },
  {
    id: 'usage',
    label: 'Usage summary',
    method: 'GET',
    path: '/api/v1/usage',
    note: 'Usage ledger aggregates for the org.',
  },
  {
    id: 'metrics',
    label: 'Processing metrics',
    method: 'GET',
    path: '/api/v1/metrics',
    note: 'Estimated AI cost metrics (not a provider invoice).',
  },
  {
    id: 'workflows',
    label: 'Workflow definitions',
    method: 'GET',
    path: '/api/v1/workflows',
    note: 'Builtin and org workflow definitions.',
  },
]

/**
 * In-browser API playground for the Developer / Docs surface.
 * Defaults to the signed-in session cookie; optionally sends a Bearer API key.
 */
export function ApiPlayground() {
  const [endpointId, setEndpointId] = useState(ENDPOINTS[0].id)
  const [bearer, setBearer] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<number | null>(null)
  const [body, setBody] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const endpoint = ENDPOINTS.find((e) => e.id === endpointId) ?? ENDPOINTS[0]

  async function run() {
    setBusy(true)
    setError(null)
    setStatus(null)
    setBody(null)
    try {
      const headers: Record<string, string> = {}
      const key = bearer.trim()
      if (key) headers.Authorization = `Bearer ${key}`
      const res = await fetch(endpoint.path, { method: endpoint.method, headers })
      setStatus(res.status)
      const text = await res.text()
      try {
        setBody(JSON.stringify(JSON.parse(text), null, 2))
      } catch {
        setBody(text.slice(0, 4000) || '(empty body)')
      }
    } catch {
      setError('Request failed — check network and try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3">
      <div>
        <h3 className="font-display text-2xl">API playground</h3>
        <p className="mt-1 text-sm text-ink-secondary">
          Call read-only public API routes from this browser. Leave the key blank to use your signed-in
          session, or paste a live <code className="rounded bg-paper px-1 text-xs">nx_live_…</code> key.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {ENDPOINTS.map((e) => (
          <button
            key={e.id}
            type="button"
            onClick={() => setEndpointId(e.id)}
            className={endpointId === e.id ? btnPrimary : btnSecondary}
          >
            {e.label}
          </button>
        ))}
      </div>

      <p className="text-xs text-ink-muted">
        <code className="rounded bg-paper px-1">
          {endpoint.method} {endpoint.path}
        </code>{' '}
        — {endpoint.note}
      </p>

      <label className="block text-xs text-ink-muted">
        <span className="mb-1 block">API key (optional)</span>
        <input
          type="password"
          autoComplete="off"
          value={bearer}
          onChange={(e) => setBearer(e.target.value)}
          placeholder="nx_live_… (optional — session used if empty)"
          className={inputClass}
        />
      </label>

      <button type="button" disabled={busy} onClick={() => void run()} className={btnPrimary}>
        {busy ? 'Running…' : 'Send request'}
      </button>

      {error && <p className="text-sm text-[var(--nx-danger)]">{error}</p>}

      {(status != null || body) && (
        <div className="rounded-2xl border border-ink/10 bg-ink p-4 text-paper">
          {status != null && (
            <p className="mb-2 text-xs uppercase tracking-wide text-white/70">HTTP {status}</p>
          )}
          <pre className="max-h-80 overflow-auto whitespace-pre-wrap text-xs leading-relaxed">
            {body}
          </pre>
        </div>
      )}
    </div>
  )
}
