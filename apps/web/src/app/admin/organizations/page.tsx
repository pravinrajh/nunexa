'use client'

import { useEffect, useState } from 'react'
import { Skeleton, StatusBadge, inputClass } from '@/frontend/ui'

type OrgRow = {
  id: string
  name: string
  status: string
  retention_days: number
  member_count: number
  job_count: number
  api_key_count: number
  free_jobs_used: number
  latest_subscription: {
    status: string
    plan_code: string
    pages_remaining_month: number
  } | null
  created_at: string
}

export default function AdminOrganizationsPage() {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<OrgRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    const t = window.setTimeout(async () => {
      setLoading(true)
      try {
        const res = await fetch(`/api/platform/organizations?q=${encodeURIComponent(q)}&limit=50`)
        const data = await res.json()
        if (cancelled) return
        if (!res.ok) {
          setError(data?.error?.message ?? 'Forbidden')
          return
        }
        setError(null)
        setRows(data.organizations ?? [])
      } catch {
        if (!cancelled) setError('Unable to load organisations')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }, 200)
    return () => {
      cancelled = true
      window.clearTimeout(t)
    }
  }, [q])

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/raghul_icons/building.png" alt="" width={56} height={56} className="kpi-ico-png mt-0.5" draggable={false} />
        <div>
          <h1 className="font-display text-3xl font-bold">Organisations</h1>
          <p className="mt-1 text-sm text-ink-secondary">Tenant directory — no document contents.</p>
        </div>
      </div>
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search by name"
        className={`${inputClass} max-w-md`}
      />
      {error && <p className="text-sm text-[var(--nx-danger)]">{error}</p>}
      {loading ? (
        <Skeleton className="h-40" />
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-line bg-white">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <thead>
              <tr className="border-b border-line nx-type-micro text-ink-muted">
                <th className="px-4 py-3">Name</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Members</th>
                <th className="px-4 py-3">Jobs</th>
                <th className="px-4 py-3">Plan</th>
                <th className="px-4 py-3">Retention</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((o) => (
                <tr key={o.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-3 font-medium">{o.name}</td>
                  <td className="px-4 py-3">
                    <StatusBadge status={o.status} tone={o.status === 'active' ? 'ok' : 'warn'} />
                  </td>
                  <td className="px-4 py-3">{o.member_count}</td>
                  <td className="px-4 py-3">{o.job_count}</td>
                  <td className="px-4 py-3 text-xs text-ink-muted">
                    {o.latest_subscription
                      ? `${o.latest_subscription.plan_code} · ${o.latest_subscription.status}`
                      : '—'}
                  </td>
                  <td className="px-4 py-3">{o.retention_days}d</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
