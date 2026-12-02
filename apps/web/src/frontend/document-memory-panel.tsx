'use client'

import { useCallback, useEffect, useState } from 'react'
import { ConfirmDialog, EmptyState, SectionCard, StatusBadge, btnSecondary, btnSecondarySm, focusRing } from './ui'
import { SlidingChipRow } from './sliding-chip-row'

type MemoryRow = {
  id: string
  fingerprint: string
  doc_type: string | null
  template_id: string | null
  rule_count: number
  rule_fields: string[]
  success_count: number
  fail_count: number
  quarantined: boolean
  status: string
  last_seen_at: string
}

export function DocumentMemoryPanel({ canManage = false }: { canManage?: boolean }) {
  const [rows, setRows] = useState<MemoryRow[]>([])
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<'all' | 'quarantined' | 'active'>('all')
  const [pending, setPending] = useState<{ id: string; action: 'unquarantine' | 'disable' } | null>(
    null,
  )
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/document-memory')
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Unable to load Document Memory')
        return
      }
      setRows(data.memories ?? [])
      setNote(data.note ?? null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function applyAction() {
    if (!pending) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/document-memory/${pending.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: pending.action }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Update failed')
        return
      }
      setPending(null)
      void load()
    } finally {
      setBusy(false)
    }
  }

  const visible = rows.filter((r) => {
    if (filter === 'quarantined') return r.quarantined
    if (filter === 'active') return !r.quarantined
    return true
  })

  return (
    <SectionCard eyebrow="Document Memory" title="Learned layouts for your organisation">
      <p className="max-w-2xl text-sm text-ink-secondary">
        When Nunexa successfully extracts a repeating document layout with rules, it stores a fingerprint
        so the next similar file can skip the LLM. Published template rules always win. Quarantined rules
        are skipped automatically after repeated failures.
      </p>
      {note && <p className="mt-3 text-xs text-ink-muted">{note}</p>}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <SlidingChipRow
          activeKey={filter}
          className="nx-filter-bar inline-flex items-center rounded-2xl border border-line bg-white p-0.5"
          pillClassName="shadow-soft"
          role="group"
          aria-label="Memory filter"
        >
          {(
            [
              ['all', 'All'],
              ['active', 'Active'],
              ['quarantined', 'Quarantined'],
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
      {error && <p className="mt-3 text-sm text-red-700">{error}</p>}
      {loading && <p className="mt-4 text-sm text-ink-muted">Loading memory…</p>}
      {!loading && visible.length === 0 && (
        <div className="mt-4">
          <EmptyState
            title="No learned layouts yet"
            body="Process a few documents with a published schema. After successful rule-based extracts, fingerprints appear here."
            icon="memory"
          />
        </div>
      )}
      {!loading && visible.length > 0 && (
        <ul className="mt-4 divide-y divide-ink/10 overflow-hidden rounded-2xl border border-ink/10">
          {visible.map((row) => (
            <li
              key={row.id}
              className="flex flex-col gap-2 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
            >
              <div>
                <div className="font-medium">
                  {row.doc_type || 'unknown type'} · <code className="text-xs">{row.fingerprint}</code>
                </div>
                <div className="mt-1 text-xs text-ink-muted">
                  {row.rule_count} rule{row.rule_count === 1 ? '' : 's'}
                  {row.rule_fields.length > 0 ? ` · ${row.rule_fields.slice(0, 6).join(', ')}` : ''}
                  {row.template_id ? ' · template-scoped' : ' · org-wide'}
                  {' · '}
                  {row.success_count} ok / {row.fail_count} fail
                  {' · last '}
                  {new Date(row.last_seen_at).toLocaleDateString()}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge
                  status={row.status}
                  tone={row.quarantined ? 'error' : row.fail_count > 0 ? 'warn' : 'ok'}
                />
                {canManage && row.quarantined && (
                  <button
                    type="button"
                    className={btnSecondary}
                    onClick={() => setPending({ id: row.id, action: 'unquarantine' })}
                  >
                    Unquarantine
                  </button>
                )}
                {canManage && (
                  <button
                    type="button"
                    className={`text-xs text-ink-muted underline ${focusRing}`}
                    onClick={() => setPending({ id: row.id, action: 'disable' })}
                  >
                    Disable
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={Boolean(pending)}
        title={pending?.action === 'unquarantine' ? 'Unquarantine memory?' : 'Disable memory rules?'}
        body={
          pending?.action === 'unquarantine'
            ? 'Resets the fail streak so this fingerprint can be used again. Published template rules still take priority.'
            : 'Marks this fingerprint disabled in rules metadata. Worker will skip it until re-enabled.'
        }
        confirmLabel={pending?.action === 'unquarantine' ? 'Unquarantine' : 'Disable'}
        danger={pending?.action === 'disable'}
        busy={busy}
        onCancel={() => setPending(null)}
        onConfirm={() => void applyAction()}
      />
    </SectionCard>
  )
}
