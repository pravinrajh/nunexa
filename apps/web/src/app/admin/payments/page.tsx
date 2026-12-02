'use client'

import { useEffect, useState } from 'react'
import { Skeleton, StatusBadge, inputClass } from '@/frontend/ui'

type PaymentRow = {
  id: string
  event_type: string
  status: string
  organization_id: string | null
  amount_paise: number | null
  currency: string | null
  provider_event_id: string
  razorpay_order_id: string | null
  attempts: number
  failure_reason: string | null
  created_at: string
}

export default function AdminPaymentsPage() {
  const [status, setStatus] = useState('')
  const [rows, setRows] = useState<PaymentRow[]>([])
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      setLoading(true)
      try {
        const qs = new URLSearchParams({ limit: '50' })
        if (status) qs.set('status', status)
        const res = await fetch(`/api/platform/payments?${qs}`)
        const data = await res.json()
        if (cancelled) return
        if (!res.ok) {
          setError(data?.error?.message ?? 'Forbidden')
          return
        }
        setError(null)
        setRows(data.payments ?? [])
        setNote(data.note ?? null)
      } catch {
        if (!cancelled) setError('Unable to load payment events')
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
        <h1 className="font-display text-3xl font-bold">Payments</h1>
        <p className="mt-1 text-sm text-ink-secondary">
          Razorpay PaymentEvent inbox across tenants. No raw webhook payloads.
        </p>
      </div>
      <select
        value={status}
        onChange={(e) => setStatus(e.target.value)}
        className={`${inputClass} max-w-xs`}
      >
        <option value="">All statuses</option>
        <option value="processing">processing</option>
        <option value="processed">processed</option>
        <option value="ignored">ignored</option>
        <option value="failed">failed</option>
      </select>
      {note && <p className="text-xs text-ink-muted">{note}</p>}
      {error && <p className="text-sm text-[var(--nx-danger)]">{error}</p>}
      {loading ? (
        <Skeleton className="h-40" />
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-line bg-white">
          <table className="w-full min-w-[48rem] text-left text-sm">
            <thead>
              <tr className="border-b border-line text-[11px] uppercase tracking-wider text-ink-muted">
                <th className="px-4 py-3">Event</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Amount</th>
                <th className="px-4 py-3">Org</th>
                <th className="px-4 py-3">Attempts</th>
                <th className="px-4 py-3">When</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-ink-muted">
                    No payment events.
                  </td>
                </tr>
              ) : (
                rows.map((p) => (
                  <tr key={p.id} className="border-b border-line last:border-0 align-top">
                    <td className="px-4 py-3">
                      <span className="font-medium">{p.event_type}</span>
                      <span className="mt-0.5 block text-[11px] text-ink-muted">
                        {p.provider_event_id}
                        {p.razorpay_order_id ? ` · order ${p.razorpay_order_id}` : ''}
                      </span>
                      {p.failure_reason && (
                        <span className="mt-0.5 block text-[11px] text-[var(--nx-danger)]">
                          {p.failure_reason}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge
                        status={p.status}
                        tone={
                          p.status === 'processed'
                            ? 'ok'
                            : p.status === 'failed'
                              ? 'error'
                              : p.status === 'processing'
                                ? 'warn'
                                : 'neutral'
                        }
                      />
                    </td>
                    <td className="px-4 py-3">
                      {p.amount_paise != null
                        ? `₹${(p.amount_paise / 100).toFixed(2)} ${p.currency || 'INR'}`
                        : '—'}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">
                      {p.organization_id ? `${p.organization_id.slice(0, 10)}…` : '—'}
                    </td>
                    <td className="px-4 py-3">{p.attempts}</td>
                    <td className="px-4 py-3 text-xs text-ink-muted">
                      {new Date(p.created_at).toLocaleString()}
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
