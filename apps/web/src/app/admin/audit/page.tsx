'use client'

import { useEffect, useState } from 'react'
import { Skeleton, inputClass } from '@/frontend/ui'

type AuditRow = {
  id: string
  organization_id: string
  actor_type: string
  actor_id: string | null
  action: string
  resource_type: string | null
  resource_id: string | null
  timestamp: string
}

export default function AdminAuditPage() {
  const [orgId, setOrgId] = useState('')
  const [action, setAction] = useState('')
  const [rows, setRows] = useState<AuditRow[]>([])
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    const t = window.setTimeout(async () => {
      setLoading(true)
      try {
        const qs = new URLSearchParams({ limit: '50' })
        if (orgId.trim()) qs.set('organization_id', orgId.trim())
        if (action.trim()) qs.set('action', action.trim())
        const res = await fetch(`/api/platform/audit?${qs}`)
        const data = await res.json()
        if (cancelled) return
        if (!res.ok) {
          setError(data?.error?.message ?? 'Forbidden')
          return
        }
        setError(null)
        setRows(data.events ?? [])
        setNote(data.note ?? null)
      } catch {
        if (!cancelled) setError('Unable to load audit events')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }, 200)
    return () => {
      cancelled = true
      window.clearTimeout(t)
    }
  }, [orgId, action])

  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-display text-3xl font-bold">Audit</h1>
        <p className="mt-1 text-sm text-ink-secondary">
          Cross-tenant audit actions. Metadata payloads are not exposed here.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <input
          value={orgId}
          onChange={(e) => setOrgId(e.target.value)}
          placeholder="Filter organization id"
          className={`${inputClass} max-w-xs`}
        />
        <input
          value={action}
          onChange={(e) => setAction(e.target.value)}
          placeholder="Filter action contains…"
          className={`${inputClass} max-w-xs`}
        />
      </div>
      {note && <p className="text-xs text-ink-muted">{note}</p>}
      {error && <p className="text-sm text-[var(--nx-danger)]">{error}</p>}
      {loading ? (
        <Skeleton className="h-40" />
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-line bg-white">
          <table className="w-full min-w-[48rem] text-left text-sm">
            <thead>
              <tr className="border-b border-line text-[11px] uppercase tracking-wider text-ink-muted">
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Org</th>
                <th className="px-4 py-3">Actor</th>
                <th className="px-4 py-3">Resource</th>
                <th className="px-4 py-3">When</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-ink-muted">
                    No audit events.
                  </td>
                </tr>
              ) : (
                rows.map((e) => (
                  <tr key={e.id} className="border-b border-line last:border-0 align-top">
                    <td className="px-4 py-3 font-medium">{e.action}</td>
                    <td className="px-4 py-3 font-mono text-xs">
                      {e.organization_id.slice(0, 10)}…
                    </td>
                    <td className="px-4 py-3 text-xs text-ink-muted">
                      {e.actor_type}
                      {e.actor_id ? ` · ${e.actor_id.slice(0, 8)}…` : ''}
                    </td>
                    <td className="px-4 py-3 text-xs text-ink-muted">
                      {e.resource_type || '—'}
                      {e.resource_id ? ` · ${e.resource_id.slice(0, 8)}…` : ''}
                    </td>
                    <td className="px-4 py-3 text-xs text-ink-muted">
                      {new Date(e.timestamp).toLocaleString()}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
