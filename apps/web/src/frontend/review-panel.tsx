'use client'

import { useCallback, useEffect, useState } from 'react'
import { EmptyState, SectionCard, StatusBadge, btnPrimary, btnSecondarySm, focusRing } from './ui'
import { SlidingChipRow } from './sliding-chip-row'

type ReviewJob = {
  id: string
  fileName: string
  status: string
  stage: string | null
  pageCount: number | null
  createdAt: string
  errorMessage?: string | null
  doc_type?: string | null
  needs_review?: boolean
  low_confidence_fields?: number
  validation_issues?: number
}

export function ReviewPanel({ onOpenJob }: { onOpenJob: (id: string, fileName: string, status: string) => void }) {
  const [jobs, setJobs] = useState<ReviewJob[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<'pending' | 'awaiting_selection' | 'failed'>('pending')

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const qs =
        filter === 'pending'
          ? 'review=1&limit=50'
          : `status=${encodeURIComponent(filter)}&limit=50`
      const res = await fetch(`/api/jobs?${qs}`)
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Unable to load review queue')
        return
      }
      setJobs(data.jobs ?? [])
    } catch {
      setError('Unable to load review queue')
    } finally {
      setLoading(false)
    }
  }, [filter])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <div className="space-y-5">
      <SectionCard eyebrow="Review Center" title="Documents that need attention">
        <p className="text-sm text-ink-secondary">
          Pending field selection, low-confidence completed extracts, validation issues, and failures.
          Open a row to continue review in Studio. Bounding-box overlays appear only when the worker
          provides evidence (not fabricated).
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <SlidingChipRow
            activeKey={filter}
            className="nx-filter-bar inline-flex items-center rounded-2xl border border-line bg-white p-0.5"
            pillClassName="shadow-soft"
            role="group"
            aria-label="Review queue filter"
          >
            {(
              [
                ['pending', 'Needs review'],
                ['awaiting_selection', 'Awaiting fields'],
                ['failed', 'Failed'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                data-chip={id}
                aria-pressed={filter === id}
                onClick={() => setFilter(id)}
                className={`nx-chip nx-filter-chip relative z-[1] px-3 text-xs font-semibold ${focusRing} ${
                  filter === id ? 'is-active' : 'text-ink-muted hover:text-ink'
                }`}
              >
                {label}
              </button>
            ))}
          </SlidingChipRow>
          <button type="button" onClick={() => void load()} className={`nx-filter-chip ${btnSecondarySm}`}>
            Refresh
          </button>
        </div>
        {error && <p className="mt-3 text-sm text-[var(--nx-danger)]">{error}</p>}
        {loading && <p className="mt-4 text-sm text-ink-muted">Loading queue…</p>}
        {!loading && jobs.length === 0 && (
          <div className="mt-4">
            <EmptyState title="Queue clear" body="No documents match this filter right now." icon="check" />
          </div>
        )}
        {!loading && jobs.length > 0 && (
          <ul className="mt-4 divide-y divide-line overflow-hidden rounded-2xl border border-line">
            {jobs.map((j) => (
              <li key={j.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
                <div className="min-w-0">
                  <div className="truncate font-semibold">{j.fileName}</div>
                  <div className="mt-1 flex flex-wrap gap-2 text-xs text-ink-muted">
                    <span>{j.doc_type || 'untyped'}</span>
                    <span>· {new Date(j.createdAt).toLocaleString()}</span>
                    {(j.low_confidence_fields ?? 0) > 0 && (
                      <span className="text-[var(--nx-warn)]">{j.low_confidence_fields} low-confidence</span>
                    )}
                    {(j.validation_issues ?? 0) > 0 && (
                      <span className="text-[var(--nx-warn)]">{j.validation_issues} validation</span>
                    )}
                    {j.errorMessage && <span className="text-[var(--nx-danger)]">{j.errorMessage}</span>}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge
                    status={j.status}
                    tone={
                      j.status === 'failed'
                        ? 'error'
                        : j.status === 'awaiting_selection'
                          ? 'warn'
                          : 'neutral'
                    }
                  />
                  <button
                    type="button"
                    className={btnPrimary}
                    onClick={() => onOpenJob(j.id, j.fileName, j.status)}
                  >
                    Open
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </div>
  )
}
