'use client'

import { useEffect, useMemo, useState } from 'react'
import { KpiStat, Skeleton, StatusBadge, btnPrimary, btnSecondary, focusRing } from './ui'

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
  kind: 'tab' | 'review' | 'studio' | 'documents'
  accent?: 'teal' | 'green' | 'rose' | 'orange' | 'blue'
}

const OPERATE: Destination[] = [
  {
    id: 'review',
    title: 'Review Center',
    body: 'Low confidence, awaiting fields, failures',
    kind: 'review',
    accent: 'rose',
  },
  {
    id: 'memory',
    title: 'Document Memory',
    body: 'Learned layouts and quarantine',
    kind: 'tab',
    accent: 'teal',
  },
  {
    id: 'workflows',
    title: 'Workflows',
    body: 'Builtin automation and run history',
    kind: 'tab',
    accent: 'blue',
  },
]

const CONFIGURE: Destination[] = [
  {
    id: 'schemas',
    title: 'Schemas',
    body: 'Draft, publish, and T3 extraction rules',
    kind: 'tab',
    accent: 'teal',
  },
  {
    id: 'keys',
    title: 'Developer',
    body: 'API keys, webhooks, playground',
    kind: 'tab',
    accent: 'blue',
  },
  {
    id: 'billing',
    title: 'Billing',
    body: 'Plans, packs, and balances',
    kind: 'tab',
    accent: 'orange',
  },
  {
    id: 'usage',
    title: 'Usage',
    body: 'Per-schema consumption',
    kind: 'tab',
    accent: 'green',
  },
  {
    id: 'team',
    title: 'Team & org',
    body: 'Members, invites, retention',
    kind: 'tab',
    accent: 'blue',
  },
]

type Guide = {
  eyebrow: string
  title: string
  body: string
  primaryLabel: string
  primaryAction: () => void
  secondaryLabel?: string
  secondaryAction?: () => void
  tone: 'teal' | 'rose' | 'orange' | 'green'
}

export function WorkspaceOverview({
  orgName,
  onNavigate,
  onOpenReview,
  onOpenStudio,
  onOpenDocuments,
}: {
  orgName?: string | null
  onNavigate: (tab: string) => void
  onOpenReview?: () => void
  onOpenStudio?: () => void
  onOpenDocuments?: () => void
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
    if (dest.kind === 'studio') {
      onOpenStudio?.()
      return
    }
    if (dest.kind === 'documents') {
      onOpenDocuments?.()
      return
    }
    onNavigate(dest.id)
  }

  const guide = useMemo<Guide | null>(() => {
    if (loading) return null
    const awaiting = stats?.awaiting_review ?? 0
    const total = stats?.total ?? 0
    const failed = stats?.failed ?? 0
    const checkout = Boolean(quota?.checkout_required)

    if (awaiting > 0) {
      return {
        eyebrow: 'Needs you',
        title: `${awaiting} document${awaiting === 1 ? '' : 's'} waiting for review`,
        body: 'Open Review Center to confirm fields, fix low-confidence values, and keep the pipeline moving.',
        primaryLabel: 'Open Review',
        primaryAction: () => onOpenReview?.(),
        secondaryLabel: 'Browse documents',
        secondaryAction: () => onOpenDocuments?.(),
        tone: 'rose',
      }
    }
    if (failed > 0) {
      return {
        eyebrow: 'Attention',
        title: `${failed} failed job${failed === 1 ? '' : 's'} to clear`,
        body: 'Retry or correct failed extracts so your shelf stays trustworthy.',
        primaryLabel: 'Open Review',
        primaryAction: () => onOpenReview?.(),
        secondaryLabel: 'Go to Studio',
        secondaryAction: () => onOpenStudio?.(),
        tone: 'orange',
      }
    }
    if (total === 0) {
      return {
        eyebrow: 'Start here',
        title: 'Extract your first document',
        body: 'Drop a PDF or photo in Studio, pick the fields you need, and watch Nunexa fill the shelf.',
        primaryLabel: 'Open Studio',
        primaryAction: () => onOpenStudio?.(),
        secondaryLabel: 'Set up a schema',
        secondaryAction: () => onNavigate('schemas'),
        tone: 'teal',
      }
    }
    if (checkout) {
      return {
        eyebrow: 'Quota',
        title: 'You’re out of free extracts',
        body: 'Upgrade or buy a page pack in Billing to keep processing without interruption.',
        primaryLabel: 'Open Billing',
        primaryAction: () => onNavigate('billing'),
        secondaryLabel: 'Check usage',
        secondaryAction: () => onNavigate('usage'),
        tone: 'orange',
      }
    }
    return {
      eyebrow: 'Next step',
      title: 'Keep the shelf growing',
      body: 'Run another extract in Studio, or tighten schemas and webhooks so downstream systems stay in sync.',
      primaryLabel: 'Open Studio',
      primaryAction: () => onOpenStudio?.(),
      secondaryLabel: 'Developer tools',
      secondaryAction: () => onNavigate('keys'),
      tone: 'green',
    }
  }, [loading, stats, quota, onNavigate, onOpenReview, onOpenStudio, onOpenDocuments])

  const docTypes = Object.entries(stats?.doc_type_sample || {})

  return (
    <div className="nx-ws-shell nx-surface-enter">
      <header className="nx-ws-hero">
        <div className="nx-ws-hero-copy">
          <p className="nx-kicker">Workspace</p>
          <h2 className="mt-2 font-display text-3xl font-bold tracking-tight sm:text-4xl">
            {orgName || 'Your organisation'}
          </h2>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-ink-secondary">
            Live job counts and entitlements — follow the guide below, tap a metric card, or jump into
            operate and configure shortcuts.
          </p>
        </div>
        {guide ? (
          <aside className="nx-ws-guide" data-tone={guide.tone}>
            <div className="nx-ws-guide-pulse" aria-hidden />
            <p className="nx-ws-guide-eyebrow">{guide.eyebrow}</p>
            <h3 className="nx-ws-guide-title">{guide.title}</h3>
            <p className="nx-ws-guide-body">{guide.body}</p>
            <div className="nx-ws-guide-actions">
              <button type="button" className={btnPrimary} onClick={guide.primaryAction}>
                {guide.primaryLabel}
              </button>
              {guide.secondaryLabel && guide.secondaryAction ? (
                <button type="button" className={btnSecondary} onClick={guide.secondaryAction}>
                  {guide.secondaryLabel}
                </button>
              ) : null}
            </div>
          </aside>
        ) : (
          <div className="nx-ws-guide nx-ws-guide-skeleton" aria-hidden>
            <Skeleton className="h-4 w-24" />
            <Skeleton className="mt-3 h-6 w-3/4" />
            <Skeleton className="mt-2 h-12 w-full" />
          </div>
        )}
      </header>

      {loading ? (
        <div className="nx-ws-metrics">
          <Skeleton className="h-[168px] rounded-[18px]" />
          <Skeleton className="h-[168px] rounded-[18px]" />
          <Skeleton className="h-[168px] rounded-[18px]" />
          <Skeleton className="h-[168px] rounded-[18px]" />
        </div>
      ) : (
        <div className="nx-ws-metrics nx-stagger" aria-label="Organisation metrics">
          <KpiStat
            label="Documents"
            value={String(stats?.total ?? 0)}
            hint="All time"
            tone="teal"
            icon="assets"
            linked
            onClick={() => onOpenDocuments?.()}
          />
          <KpiStat
            label="Successful"
            value={String(stats?.completed ?? 0)}
            hint={
              stats?.success_rate_pct != null ? `${stats.success_rate_pct}% success` : 'Completed jobs'
            }
            tone="green"
            icon="check"
            linked
            onClick={() => onOpenDocuments?.()}
          />
          <KpiStat
            label="Needs attention"
            value={String(stats?.awaiting_review ?? 0)}
            hint={`${stats?.processing ?? 0} processing`}
            tone="rose"
            icon="warning"
            linked
            onClick={() => onOpenReview?.()}
          />
          <KpiStat
            label={entitlementLabel}
            value={entitlementValue}
            hint={entitlementHint}
            tone="orange"
            icon="box"
            linked
            animateValue={quota?.mode === 'paid_pages'}
            onClick={() => onNavigate('billing')}
          />
        </div>
      )}

      <div className="nx-ws-split">
        <section className="nx-ws-panel nx-ws-panel-lift">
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
            <div className="nx-ws-empty">
              <div className="nx-ws-empty-orb" aria-hidden />
              <p className="nx-ws-empty-title">Your shelf is empty</p>
              <p className="nx-ws-empty-body">
                Drop a PDF or photo in Studio to start extracting — results land here automatically.
              </p>
              <button type="button" className={`${btnPrimary} mt-4`} onClick={() => onOpenStudio?.()}>
                Open Studio
              </button>
            </div>
          ) : (
            <ul className="nx-ws-recent">
              {(stats?.recent || []).slice(0, 6).map((j, i) => (
                <li key={j.id} style={{ animationDelay: `${80 + i * 45}ms` }}>
                  <button
                    type="button"
                    className={`nx-ws-recent-row ${focusRing}`}
                    onClick={() => onOpenDocuments?.()}
                  >
                    <span className="nx-ws-recent-dot" data-status={j.status} aria-hidden />
                    <span className="min-w-0 flex-1 truncate font-medium">{j.file_name}</span>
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
                  </button>
                </li>
              ))}
            </ul>
          )}

          {docTypes.length > 0 && (
            <div className="mt-5 border-t border-line pt-4">
              <p className="nx-type-micro text-ink-muted">
                Recent classifications
              </p>
              <ul className="mt-2 flex flex-wrap gap-2">
                {docTypes.map(([t, n]) => (
                  <li key={t} className="nx-ws-chip">
                    <span className="font-medium text-ink">{t}</span>
                    <span className="ml-1.5 tabular-nums text-ink-muted">{n}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        <section className="space-y-4">
          <div className="nx-ws-panel nx-ws-panel-lift">
            <p className="nx-kicker">Operate</p>
            <h3 className="mt-1 font-display text-2xl tracking-tight">Keep work moving</h3>
            <div className="mt-4 space-y-2">
              {OPERATE.map((dest) => (
                <button
                  key={dest.id}
                  type="button"
                  onClick={() => go(dest)}
                  className={`nx-ws-tile ${focusRing}`}
                  data-accent={dest.accent}
                >
                  <span>
                    <span className="nx-ws-link-title">{dest.title}</span>
                    <span className="nx-ws-link-body block">{dest.body}</span>
                  </span>
                  <span className="nx-ws-tile-go" aria-hidden>
                    Open
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="nx-ws-panel nx-ws-panel-lift">
            <p className="nx-kicker">Configure</p>
            <h3 className="mt-1 font-display text-2xl tracking-tight">Organisation setup</h3>
            <div className="mt-4 space-y-2">
              {CONFIGURE.map((dest) => (
                <button
                  key={dest.id}
                  type="button"
                  onClick={() => go(dest)}
                  className={`nx-ws-tile ${focusRing}`}
                  data-accent={dest.accent}
                >
                  <span>
                    <span className="nx-ws-link-title">{dest.title}</span>
                    <span className="nx-ws-link-body block">{dest.body}</span>
                  </span>
                  <span className="nx-ws-tile-go" aria-hidden>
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
