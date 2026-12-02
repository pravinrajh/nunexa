'use client'

import { useEffect, useState } from 'react'
import { Skeleton, StatusBadge, focusRing } from './ui'

type Stats = {
  total: number
  completed: number
  failed: number
  awaiting_review: number
  processing: number
  success_rate_pct: number | null
  recent: Array<{
    id: string
    file_name: string
    status: string
    created_at: string
  }>
  doc_type_sample: Record<string, number>
}

type Quota = {
  mode?: string
  plan_code?: string
  pages_remaining?: number
  free_used?: number
  free_limit?: number
  checkout_required?: boolean
}

type Destination = {
  id: string
  title: string
  body: string
  kind: 'tab' | 'review'
}

const OPERATE: Destination[] = [
  {
    id: 'review',
    title: 'Review Center',
    body: 'Low confidence, awaiting fields, failures',
    kind: 'review',
  },
  {
    id: 'memory',
    title: 'Document Memory',
    body: 'Learned layouts and quarantine',
    kind: 'tab',
  },
  {
    id: 'workflows',
    title: 'Workflows',
    body: 'Builtin automation and run history',
    kind: 'tab',
  },
]

const CONFIGURE: Destination[] = [
  {
    id: 'schemas',
    title: 'Schemas',
    body: 'Draft, publish, and T3 extraction rules',
    kind: 'tab',
  },
  {
    id: 'keys',
    title: 'Developer',
    body: 'API keys, webhooks, playground',
    kind: 'tab',
  },
  {
    id: 'billing',
    title: 'Billing',
    body: 'Plans, packs, and balances',
    kind: 'tab',
  },
  {
    id: 'usage',
    title: 'Usage',
    body: 'Per-schema consumption',
    kind: 'tab',
  },
  {
    id: 'team',
    title: 'Team & org',
    body: 'Members, invites, retention',
    kind: 'tab',
  },
]

export function WorkspaceOverview({
  orgName,
  onNavigate,
  onOpenReview,
}: {
  orgName?: string | null
  onNavigate: (tab: string) => void
  onOpenReview?: () => void
}) {
  const [loading, setLoading] = useState(true)
  const [stats, setStats] = useState<Stats | null>(null)
  const [quota, setQuota] = useState<Quota | null>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch('/api/jobs?stats=1&limit=8')
        if (!res.ok || cancelled) return
        const data = await res.json()
        if (cancelled) return
        setQuota(data.quota ?? null)
        setStats(data.stats ?? null)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const entitlementLabel =
    quota?.mode === 'paid_pages' ? 'Pages remaining' : 'Free extracts used'
  const entitlementValue =
    quota?.mode === 'paid_pages'
      ? String(quota.pages_remaining ?? 0)
      : `${quota?.free_used ?? 0}/${quota?.free_limit ?? 7}`
  const entitlementHint =
    quota?.plan_code || (quota?.checkout_required ? 'Upgrade in Billing' : 'Free tier')

  function go(dest: Destination) {
    if (dest.kind === 'review') {
      onOpenReview?.()
      return
    }
    onNavigate(dest.id)
  }

  const docTypes = Object.entries(stats?.doc_type_sample || {})

  return (
    <div className="nx-ws-shell nx-surface-enter">
      <header className="max-w-3xl">
        <p className="nx-kicker">Workspace</p>
        <h2 className="mt-2 font-display text-3xl font-bold tracking-tight sm:text-4xl">
          {orgName || 'Your organisation'}
        </h2>
        <p className="mt-2 max-w-xl text-sm leading-relaxed text-ink-secondary">
          Live job counts and entitlements for this organisation — open Review when something needs a
          human pass, or configure schemas and API access below.
        </p>
      </header>

      {loading ? (
        <div className="grid gap-3 sm:grid-cols-4">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      ) : (
        <div className="nx-ws-metrics" aria-label="Organisation metrics">
          <div className="nx-ws-metric">
            <p className="nx-ws-metric-label">Documents</p>
            <p className="nx-ws-metric-value">{stats?.total ?? 0}</p>
            <p className="nx-ws-metric-hint">All time</p>
          </div>
          <div className="nx-ws-metric">
            <p className="nx-ws-metric-label">Successful</p>
            <p className="nx-ws-metric-value">{stats?.completed ?? 0}</p>
            <p className="nx-ws-metric-hint">
              {stats?.success_rate_pct != null ? `${stats.success_rate_pct}% success` : 'Completed jobs'}
            </p>
          </div>
          <div className="nx-ws-metric">
            <p className="nx-ws-metric-label">Needs attention</p>
            <p className="nx-ws-metric-value">{stats?.awaiting_review ?? 0}</p>
            <p className="nx-ws-metric-hint">{stats?.processing ?? 0} processing</p>
          </div>
          <div className="nx-ws-metric">
            <p className="nx-ws-metric-label">{entitlementLabel}</p>
            <p className="nx-ws-metric-value">{entitlementValue}</p>
            <p className="nx-ws-metric-hint">{entitlementHint}</p>
          </div>
        </div>
      )}

      <div className="nx-ws-split">
        <section className="nx-ws-panel">
          <div className="mb-4 flex items-end justify-between gap-3">
            <div>
              <p className="nx-kicker">Activity</p>
              <h3 className="mt-1 font-display text-2xl tracking-tight">Recent documents</h3>
            </div>
            {(stats?.failed ?? 0) > 0 && (
              <StatusBadge status={`${stats?.failed} failed`} tone="warn" />
            )}
          </div>

          {(stats?.recent || []).length === 0 ? (
            <p className="text-sm text-ink-muted">
              No documents yet. Drop a file in Studio to start the shelf.
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {(stats?.recent || []).slice(0, 6).map((j) => (
                <li key={j.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                  <span className="min-w-0 truncate font-medium">{j.file_name}</span>
                  <StatusBadge
                    status={j.status}
                    tone={
                      j.status === 'completed'
                        ? 'ok'
                        : j.status === 'failed' || j.status === 'canceled'
                          ? 'error'
                          : 'warn'
                    }
                  />
                </li>
              ))}
            </ul>
          )}

          {docTypes.length > 0 && (
            <div className="mt-5 border-t border-line pt-4">
              <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-ink-muted">
                Recent classifications
              </p>
              <ul className="mt-2 flex flex-wrap gap-2">
                {docTypes.map(([t, n]) => (
                  <li
                    key={t}
                    className="rounded-xl border border-line bg-paper px-2.5 py-1 text-xs text-ink-secondary"
                  >
                    <span className="font-medium text-ink">{t}</span>
                    <span className="ml-1.5 tabular-nums text-ink-muted">{n}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        <section className="space-y-4">
          <div className="nx-ws-panel">
            <p className="nx-kicker">Operate</p>
            <h3 className="mt-1 font-display text-2xl tracking-tight">Keep work moving</h3>
            <div className="mt-4">
              {OPERATE.map((dest) => (
                <button
                  key={dest.id}
                  type="button"
                  onClick={() => go(dest)}
                  className={`nx-ws-link ${focusRing}`}
                >
                  <span>
                    <span className="nx-ws-link-title">{dest.title}</span>
                    <span className="nx-ws-link-body block">{dest.body}</span>
                  </span>
                  <span className="nx-ws-link-go" aria-hidden>
                    Open
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="nx-ws-panel">
            <p className="nx-kicker">Configure</p>
            <h3 className="mt-1 font-display text-2xl tracking-tight">Organisation setup</h3>
            <div className="mt-4">
              {CONFIGURE.map((dest) => (
                <button
                  key={dest.id}
                  type="button"
                  onClick={() => go(dest)}
                  className={`nx-ws-link ${focusRing}`}
                >
                  <span>
                    <span className="nx-ws-link-title">{dest.title}</span>
                    <span className="nx-ws-link-body block">{dest.body}</span>
                  </span>
                  <span className="nx-ws-link-go" aria-hidden>
                    Open
                  </span>
                </button>
              ))}
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}
