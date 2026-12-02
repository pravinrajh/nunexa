'use client'

import { useEffect, useState } from 'react'
import { Skeleton, StatusBadge, inputClass } from '@/frontend/ui'

type JobRow = {
  id: string
  organization_id: string | null
  status: string
  stage: string | null
  channel: string
  page_count: number | null
  error_code: string | null
  created_at: string
  original_deleted: boolean
  total_processing_ms: number | null
}

export default function AdminJobsPage() {
  const [status, setStatus] = useState('')
  const [rows, setRows] = useState<JobRow[]>([])
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      setLoading(true)
      try {
        const qs = status ? `?status=${encodeURIComponent(status)}&limit=50` : '?limit=50'
        const res = await fetch(`/api/platform/jobs${qs}`)
        const data = await res.json()
        if (cancelled) return
        if (!res.ok) {
          setError(data?.error?.message ?? 'Forbidden')
          return
        }
        setError(null)
        setRows(data.jobs ?? [])
        setNote(data.privacy_note ?? null)
      } catch {
        if (!cancelled) setError('Unable to load jobs')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [status])

  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-display text-3xl font-bold">Processing jobs</h1>
        <p className="mt-1 text-sm text-ink-secondary">Metadata only — file names and extracted values omitted.</p>
      </div>
      <select value={status} onChange={(e) => setStatus(e.target.value)} className={`${inputClass} max-w-xs`}>
        <option value="">All statuses</option>
        <option value="queued">queued</option>
        <option value="awaiting_selection">awaiting_selection</option>
        <option value="completed">completed</option>
        <option value="failed">failed</option>
      </select>
      {note && <p className="text-xs text-ink-muted">{note}</p>}
      {error && <p className="text-sm text-[var(--nx-danger)]">{error}</p>}
      {loading ? (
        <Skeleton className="h-40" />
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-line bg-white">
          <table className="w-full min-w-[44rem] text-left text-sm">
            <thead>
              <tr className="border-b border-line text-[11px] uppercase tracking-wider text-ink-muted">
                <th className="px-4 py-3">Job</th>
                <th className="px-4 py-3">Org</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Channel</th>
                <th className="px-4 py-3">Pages</th>
                <th className="px-4 py-3">Created</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((j) => (
                <tr key={j.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-3 font-mono text-xs">{j.id.slice(0, 12)}…</td>
                  <td className="px-4 py-3 font-mono text-xs">
                    {j.organization_id ? `${j.organization_id.slice(0, 10)}…` : 'guest'}
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge
                      status={j.status}
                      tone={j.status === 'completed' ? 'ok' : j.status === 'failed' ? 'error' : 'warn'}
                    />
                    {j.error_code && <div className="text-[10px] text-[var(--nx-danger)]">{j.error_code}</div>}
                  </td>
                  <td className="px-4 py-3">{j.channel}</td>
                  <td className="px-4 py-3">{j.page_count ?? '—'}</td>
                  <td className="px-4 py-3 text-xs">{new Date(j.created_at).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
