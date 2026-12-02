'use client'

import { useEffect, useState } from 'react'
import { ConfirmDialog, Skeleton, StatusBadge, btnSecondary, inputClass } from '@/frontend/ui'

type UserRow = {
  id: string
  email: string
  name: string | null
  status: string
  free_jobs_used: number
  created_at: string
  organizations: Array<{ id: string; name: string; role: string }>
}

export default function AdminUsersPage() {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<UserRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [target, setTarget] = useState<{ id: string; status: 'active' | 'suspended' } | null>(null)
  const [busy, setBusy] = useState(false)

  async function load() {
    setLoading(true)
    try {
      const res = await fetch(`/api/platform/users?q=${encodeURIComponent(q)}&limit=50`)
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Forbidden')
        return
      }
      setError(null)
      setRows(data.users ?? [])
    } catch {
      setError('Unable to load users')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 200)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q])

  async function applyStatus() {
    if (!target) return
    setBusy(true)
    try {
      const res = await fetch('/api/platform/users', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: target.id, status: target.status }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Update failed')
        return
      }
      setTarget(null)
      void load()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/raghul_icons/users.png" alt="" width={56} height={56} className="kpi-ico-png mt-0.5" draggable={false} />
        <div>
          <h1 className="font-display text-3xl font-bold">Users</h1>
          <p className="mt-1 text-sm text-ink-secondary">Suspend / reactivate accounts (audited when org membership exists).</p>
        </div>
      </div>
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search email or name"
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
                <th className="px-4 py-3">User</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Orgs</th>
                <th className="px-4 py-3">Joined</th>
                <th className="px-4 py-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => (
                <tr key={u.id} className="border-b border-line last:border-0">
                  <td className="px-4 py-3">
                    <div className="font-medium">{u.name || u.email}</div>
                    <div className="text-xs text-ink-muted">{u.email}</div>
                  </td>
                  <td className="px-4 py-3">
                    <StatusBadge status={u.status} tone={u.status === 'active' ? 'ok' : 'error'} />
                  </td>
                  <td className="px-4 py-3 text-xs text-ink-muted">
                    {u.organizations.map((o) => `${o.name} (${o.role})`).join(', ') || '—'}
                  </td>
                  <td className="px-4 py-3 text-xs">{new Date(u.created_at).toLocaleDateString()}</td>
                  <td className="px-4 py-3">
                    {u.status === 'active' ? (
                      <button
                        type="button"
                        className={btnSecondary}
                        onClick={() => setTarget({ id: u.id, status: 'suspended' })}
                      >
                        Suspend
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={btnSecondary}
                        onClick={() => setTarget({ id: u.id, status: 'active' })}
                      >
                        Reactivate
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ConfirmDialog
        open={Boolean(target)}
        title={target?.status === 'suspended' ? 'Suspend user?' : 'Reactivate user?'}
        body="This affects sign-in for the account across all organisations."
        danger={target?.status === 'suspended'}
        busy={busy}
        onCancel={() => setTarget(null)}
        onConfirm={() => void applyStatus()}
      />
    </div>
  )
}
