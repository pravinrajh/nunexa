'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { KpiStat, Skeleton } from '@/frontend/ui'

type Overview = {
  users_total: number
  organizations_total: number
  jobs_total: number
  jobs_completed: number
  jobs_failed: number
  jobs_awaiting_review: number
  subscriptions_active_ish: number
  api_keys_active: number
  webhooks_active: number
  webhook_deliveries_pending: number
  webhook_deliveries_dead: number
  recent_payment_events: Array<{
    id: string
    event_type: string
    status: string
    amount_paise: number | null
    currency: string | null
    created_at: string
  }>
  note?: string
}

export default function AdminOverviewPage() {
  const [data, setData] = useState<Overview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch('/api/platform/overview')
        const json = await res.json()
        if (cancelled) return
        if (!res.ok) {
          setError(json?.error?.message ?? `Access denied (${res.status})`)
          return
        }
        setData(json)
      } catch {
        if (!cancelled) setError('Unable to load platform overview')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  if (loading) {
    return (
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="rounded-2xl border border-line bg-white p-6">
        <h1 className="font-display text-2xl font-bold">Platform admin</h1>
        <p className="mt-2 text-sm text-[var(--nx-danger)]">{error}</p>
        <p className="mt-3 text-sm text-ink-muted">
          Access requires your account email on <code className="rounded bg-paper px-1">PLATFORM_ADMIN_EMAILS</code>.
          Organisation Admin is not enough.
        </p>
        <Link href="/" className="mt-4 inline-block text-sm text-brand-teal underline">
          Back to workspace
        </Link>
      </div>
    )
  }

  if (!data) return null

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight sm:text-3xl">Platform overview</h1>
        <p className="mt-1 text-sm text-ink-secondary">
          Cross-tenant operations metrics. No document payloads are shown here.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
        <KpiStat label="Users" value={String(data.users_total)} tone="teal" icon="users" linked />
        <KpiStat label="Organisations" value={String(data.organizations_total)} tone="cyan" icon="building" linked />
        <KpiStat label="Jobs total" value={String(data.jobs_total)} tone="blue" icon="assets" linked />
        <KpiStat label="Completed" value={String(data.jobs_completed)} tone="green" icon="check" linked />
        <KpiStat label="Failed / canceled" value={String(data.jobs_failed)} tone="red" icon="eol" linked />
        <KpiStat label="Awaiting review" value={String(data.jobs_awaiting_review)} tone="orange" icon="clock" linked />
        <KpiStat label="Active API keys" value={String(data.api_keys_active)} tone="cyan" icon="key" linked />
        <KpiStat label="Webhooks active" value={String(data.webhooks_active)} tone="blue" icon="webhook" linked />
        <KpiStat label="Deliveries pending" value={String(data.webhook_deliveries_pending)} tone="amber" icon="clock" linked />
        <KpiStat label="Deliveries dead" value={String(data.webhook_deliveries_dead)} tone="rose" icon="warning" linked />
        <KpiStat label="Subscriptions (active-ish)" value={String(data.subscriptions_active_ish)} tone="green" icon="assigned" linked />
      </div>
      {data.note && <p className="text-xs text-ink-muted">{data.note}</p>}
      <section className="rounded-2xl border border-line bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-xl font-bold">Recent payment events</h2>
          <Link href="/admin/payments" className="text-sm text-brand-teal underline">
            View all payments
          </Link>
        </div>
        {data.recent_payment_events.length === 0 ? (
          <p className="mt-2 text-sm text-ink-muted">No payment events recorded.</p>
        ) : (
          <ul className="mt-3 divide-y divide-line text-sm">
            {data.recent_payment_events.map((p) => (
              <li key={p.id} className="flex flex-wrap justify-between gap-2 py-2">
                <span>
                  {p.event_type} · {p.status}
                  {p.amount_paise != null
                    ? ` · ₹${(p.amount_paise / 100).toFixed(2)} ${p.currency || 'INR'}`
                    : ''}
                </span>
                <span className="text-xs text-ink-muted">{new Date(p.created_at).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
