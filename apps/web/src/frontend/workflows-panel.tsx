'use client'

import { useCallback, useEffect, useState } from 'react'
import { EmptyState, SectionCard, StatusBadge, btnSecondary, focusRing } from './ui'

type Step = { key: string; name: string; type?: string }
type Definition = {
  id: string
  code: string
  name: string
  description: string | null
  document_type: string
  version: number
  is_builtin: boolean
  is_active: boolean
  steps: Step[]
}

type Run = {
  id: string
  workflow_definition_id: string
  job_id: string | null
  status: string
  current_step: string | null
  error_message?: string | null
  created_at: string
  completed_at: string | null
}

/**
 * Workflows UI — lists definitions and runs.
 * Creating custom definitions is not supported by the API yet; controls are read-focused.
 */
export function WorkflowsPanel() {
  const [defs, setDefs] = useState<Definition[]>([])
  const [runs, setRuns] = useState<Run[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState<Definition | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [d, r] = await Promise.all([
        fetch('/api/v1/workflows'),
        fetch('/api/v1/workflows/runs?limit=30'),
      ])
      if (!d.ok) {
        const data = await d.json().catch(() => null)
        setError(data?.error?.message ?? 'Unable to load workflows')
        return
      }
      const dj = await d.json()
      setDefs(dj.workflows ?? dj.definitions ?? [])
      if (r.ok) {
        const rj = await r.json()
        setRuns(rj.runs ?? [])
      }
    } catch {
      setError('Unable to load workflows')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function syncRun(id: string) {
    setError(null)
    const res = await fetch(`/api/v1/workflows/runs/${id}`, { method: 'POST' })
    const data = await res.json().catch(() => null)
    if (!res.ok) {
      setError(data?.error?.message ?? 'Sync failed')
      return
    }
    void load()
  }

  return (
    <div className="space-y-5">
      <SectionCard eyebrow="Automation" title="Workflows">
        <p className="text-sm text-ink-secondary">
          Built-in workflows mirror job stages (classify → extract → validate → export-ready). Custom
          definition editing is not available in the API yet — this console is for inspection and run sync.
        </p>
        <div className="mt-3 flex justify-end">
          <button type="button" onClick={() => void load()} className={`rounded-full border border-line px-3 py-1.5 text-xs ${focusRing}`}>
            Refresh
          </button>
        </div>
        {error && <p className="mt-3 text-sm text-[var(--nx-danger)]">{error}</p>}
        {loading && <p className="mt-4 text-sm text-ink-muted">Loading…</p>}
        {!loading && defs.length === 0 && (
          <EmptyState title="No workflow definitions" body="Builtin definitions seed on first API access." />
        )}
        {!loading && defs.length > 0 && (
          <ul className="mt-4 divide-y divide-line overflow-hidden rounded-2xl border border-line">
            {defs.map((w) => (
              <li key={w.id}>
                <button
                  type="button"
                  onClick={() => setSelected(selected?.id === w.id ? null : w)}
                  className={`flex w-full flex-wrap items-start justify-between gap-2 px-4 py-3 text-left text-sm hover:bg-paper ${focusRing}`}
                >
                  <span>
                    <span className="font-semibold">{w.name}</span>
                    <span className="ml-2 text-xs text-ink-muted">
                      {w.code} · v{w.version} · {w.document_type}
                      {w.is_builtin ? ' · builtin' : ''}
                    </span>
                  </span>
                  <StatusBadge status={w.is_active ? 'active' : 'inactive'} tone={w.is_active ? 'ok' : 'neutral'} />
                </button>
                {selected?.id === w.id && (
                  <div className="border-t border-line bg-paper px-4 py-3 text-xs text-ink-secondary">
                    {w.description && <p className="mb-2">{w.description}</p>}
                    <ol className="list-decimal space-y-1 pl-4">
                      {(w.steps || []).map((s) => (
                        <li key={s.key}>
                          <span className="font-medium text-ink">{s.name}</span>
                          {s.type ? ` · ${s.type}` : ''}
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <SectionCard eyebrow="Runs" title="Recent workflow runs">
        {runs.length === 0 ? (
          <p className="text-sm text-ink-muted">
            No runs yet. Attach a run via <code className="rounded bg-paper px-1">POST /api/v1/workflows/runs</code> with a job_id.
          </p>
        ) : (
          <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line">
            {runs.map((run) => (
              <li key={run.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <div>
                  <div className="font-medium">{run.id.slice(0, 10)}…</div>
                  <div className="text-xs text-ink-muted">
                    job {run.job_id ? `${run.job_id.slice(0, 8)}…` : '—'} · {run.current_step || '—'} ·{' '}
                    {new Date(run.created_at).toLocaleString()}
                  </div>
                  {run.error_message && (
                    <p className="mt-1 text-xs text-[var(--nx-danger)]">{run.error_message}</p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge status={run.status} tone={run.status === 'completed' ? 'ok' : run.status === 'failed' ? 'error' : 'warn'} />
                  <button type="button" className={btnSecondary} onClick={() => void syncRun(run.id)}>
                    Sync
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
