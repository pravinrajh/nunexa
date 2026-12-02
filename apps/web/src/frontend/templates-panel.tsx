'use client'

import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react'
import {
  EmptyState,
  StatusBadge,
  focusRing,
  schemaPreviewSample,
  useConfirm,
  btnDanger,
  btnPrimary,
  btnSecondary,
} from './ui'

/** Field as sent to / received from the API. */
type ApiField = {
  name: string
  type?: string
  required?: boolean
  description?: string
}

/** Field in local state: carries a stable client-only id used as the React key. */
type Field = ApiField & { clientId: string }

type Rule = {
  field: string
  pattern: string
  group?: number
  transform?: string | null
  description?: string
}

type ApiTemplate = {
  id: string
  name: string
  document_type: string
  fields: ApiField[]
  instructions: string | null
  is_published: boolean
  version: number
  extraction_rules: Rule[]
}

type Template = Omit<ApiTemplate, 'fields'> & { fields: Field[] }

function newClientId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `f-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** Attach clientIds to API fields; reuse previous ids by index when available so inputs keep focus. */
function hydrate(t: ApiTemplate, previous?: Template): Template {
  const prevFields = previous?.fields ?? []
  return {
    ...t,
    fields: (t.fields ?? []).map((f, i) => ({
      ...f,
      clientId: prevFields[i]?.clientId ?? newClientId(),
    })),
    extraction_rules: t.extraction_rules ?? [],
  }
}

/** Strip client-only keys before sending to the API. */
function toApiFields(fields: Field[]): ApiField[] {
  return fields.map(({ clientId, ...rest }) => {
    void clientId
    return rest
  })
}

const inputClass = `w-full rounded-2xl border border-ink/15 bg-paper px-3 py-2 text-sm disabled:opacity-70 ${focusRing}`

export function TemplatesPanel({ canManage = false }: { canManage?: boolean }) {
  const [templates, setTemplates] = useState<Template[]>([])
  const [loaded, setLoaded] = useState(false)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [newName, setNewName] = useState('')
  const [newType, setNewType] = useState('invoice')
  const { confirm, dialog: confirmDialog } = useConfirm()

  const active = templates.find((t) => t.id === activeId) ?? null
  const readOnly = !canManage || !active || active.is_published

  const preview = useMemo(
    () => (active ? schemaPreviewSample(active.fields.filter((f) => f.name.trim())) : {}),
    [active],
  )

  const load = useCallback(async (seed = false, preferId?: string) => {
    setError(null)
    try {
      const res = await fetch(`/api/templates${seed ? '?seed=1' : ''}`)
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Failed to load templates')
        return
      }
      const incoming: ApiTemplate[] = data.templates ?? []
      setTemplates(incoming.map((t) => hydrate(t)))
      setActiveId((prev) => {
        if (preferId && incoming.some((t) => t.id === preferId)) return preferId
        if (prev && incoming.some((t) => t.id === prev)) return prev
        return incoming[0]?.id ?? null
      })
    } catch {
      setError('Failed to load templates')
    } finally {
      setLoaded(true)
    }
  }, [])

  useEffect(() => {
    load(true)
  }, [load])

  function patchLocal(id: string, patch: Partial<Template>) {
    setTemplates((list) => list.map((t) => (t.id === id ? { ...t, ...patch } : t)))
  }

  function replaceFromServer(apiTemplate: ApiTemplate) {
    setTemplates((list) =>
      list.map((t) => (t.id === apiTemplate.id ? hydrate(apiTemplate, t) : t)),
    )
  }

  async function createTemplate(e: FormEvent) {
    e.preventDefault()
    if (!newName.trim()) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch('/api/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newName.trim(), document_type: newType, fields: [] }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Create failed')
        return
      }
      setNewName('')
      await load(false, data.template.id)
    } finally {
      setBusy(false)
    }
  }

  async function cloneToDraft() {
    if (!active) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch('/api/templates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: `${active.name} (copy)`,
          document_type: active.document_type,
          fields: toApiFields(active.fields),
          instructions: active.instructions,
          extraction_rules: active.extraction_rules ?? [],
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Clone failed')
        return
      }
      await load(false, data.template.id)
      setNotice('Cloned to a new draft.')
    } finally {
      setBusy(false)
    }
  }

  async function saveDraft() {
    if (!active || active.is_published) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch(`/api/templates/${active.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: toApiFields(active.fields),
          extraction_rules: active.extraction_rules,
          instructions: active.instructions ?? '',
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Save failed')
        return
      }
      replaceFromServer(data.template)
      setNotice('Draft saved.')
    } finally {
      setBusy(false)
    }
  }

  async function publish() {
    if (!active || active.is_published) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch(`/api/templates/${active.id}/publish`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Publish failed')
        return
      }
      replaceFromServer(data.template)
      setNotice('Published.')
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (!active) return
    const ok = await confirm({
      title: 'Delete template?',
      body: `“${active.name}” will be permanently removed. This cannot be undone.`,
      confirmLabel: 'Delete',
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch(`/api/templates/${active.id}`, { method: 'DELETE' })
      if (!res.ok) {
        const data = await res.json().catch(() => null)
        setError(data?.error?.message ?? 'Delete failed')
        return
      }
      setActiveId(null)
      await load()
    } finally {
      setBusy(false)
    }
  }

  function updateField(clientId: string, key: keyof ApiField, value: string | boolean) {
    if (!active || active.is_published) return
    const fields = active.fields.map((f) => (f.clientId === clientId ? { ...f, [key]: value } : f))
    patchLocal(active.id, { fields })
  }

  function addField() {
    if (!active || active.is_published) return
    const fields: Field[] = [
      ...active.fields,
      { clientId: newClientId(), name: 'new_field', type: 'string', required: false, description: '' },
    ]
    patchLocal(active.id, { fields })
  }

  function removeField(clientId: string) {
    if (!active || active.is_published) return
    patchLocal(active.id, { fields: active.fields.filter((f) => f.clientId !== clientId) })
  }

  function addRule() {
    if (!active || active.is_published) return
    const fieldHint = active.fields.find((f) => f.name.trim())?.name || 'field_name'
    patchLocal(active.id, {
      extraction_rules: [
        ...(active.extraction_rules ?? []),
        { field: fieldHint, pattern: '', group: 1, description: '' },
      ],
    })
  }

  function updateRule(index: number, key: keyof Rule, value: string | number) {
    if (!active || active.is_published) return
    const rules = (active.extraction_rules ?? []).map((r, i) =>
      i === index ? { ...r, [key]: value } : r,
    )
    patchLocal(active.id, { extraction_rules: rules })
  }

  function removeRule(index: number) {
    if (!active || active.is_published) return
    patchLocal(active.id, {
      extraction_rules: (active.extraction_rules ?? []).filter((_, i) => i !== index),
    })
  }

  const seedButton = canManage ? (
    <button type="button" disabled={busy} onClick={() => load(true)} className={btnSecondary}>
      Seed Invoice + KYC
    </button>
  ) : null

  return (
    <div className="space-y-4">
      {confirmDialog}
      <div className="rounded-2xl border border-line bg-card p-5 shadow-soft sm:p-6">
        <p className="nx-kicker">01 · Schemas</p>
        <h2 className="mt-1 font-display text-3xl tracking-tight">Documents your system expects</h2>
        <p className="mt-2 max-w-2xl text-sm text-ink-secondary">
          Each schema is one document type: invoice, purchase order, receipt, or KYC. Publish it when the
          field names match what your ERP already stores. A published schema stays fixed so live calls do
          not drift.
        </p>
        {!canManage && (
          <p className="mt-3 text-sm text-ink-muted">
            You can view published schemas. Creating, editing, and publishing requires an organisation
            admin.
          </p>
        )}

        {canManage && (
        <form onSubmit={createTemplate} className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-end">
          <label className="text-sm sm:w-56">
            <span className="mb-1 block text-ink-secondary">Name</span>
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="PO / Receipt…"
              className={inputClass}
            />
          </label>
          <label className="text-sm sm:w-40">
            <span className="mb-1 block text-ink-secondary">Type</span>
            <select
              value={newType}
              onChange={(e) => setNewType(e.target.value)}
              className={inputClass}
            >
              <option value="invoice">invoice</option>
              <option value="kyc">kyc</option>
              <option value="po">po</option>
              <option value="receipt">receipt</option>
              <option value="other">other</option>
            </select>
          </label>
          <button
            type="submit"
            disabled={busy || !newName.trim()}
            className={btnPrimary}
          >
            Create draft
          </button>
          {seedButton}
        </form>
        )}
        {error && (
          <p role="alert" className="mt-3 text-sm text-red-600">
            {error}
          </p>
        )}
        {notice && !error && (
          <p role="status" className="mt-3 text-sm text-brand-teal">
            {notice}
          </p>
        )}
      </div>

      {loaded && templates.length === 0 ? (
        <EmptyState
          title="No schemas yet"
          body="Seed the starter Invoice and KYC schemas, or create a draft above to define your own document type."
          icon="box"
          action={seedButton}
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-[240px_minmax(0,1fr)]">
          <div className="rounded-[28px] border border-ink/10 bg-card p-4 shadow-sheet">
            <h3 className="text-sm font-medium">Your templates</h3>
            <ul className="mt-2 space-y-1">
              {templates.map((t) => {
                const selected = t.id === activeId
                return (
                  <li key={t.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveId(t.id)
                        setNotice(null)
                      }}
                      aria-current={selected ? 'true' : undefined}
                      className={`w-full rounded-xl px-2 py-1.5 text-left text-sm ${focusRing} ${
                        selected ? 'bg-ink text-paper' : 'hover:bg-paper'
                      }`}
                    >
                      <div className="font-medium">{t.name}</div>
                      <div
                        className={`mt-0.5 flex flex-wrap items-center gap-1.5 text-xs ${
                          selected ? 'text-white/70' : 'text-ink-muted'
                        }`}
                      >
                        <span>
                          {t.document_type} · v{t.version}
                        </span>
                        <StatusBadge
                          status={t.is_published ? 'published' : 'draft'}
                          tone={t.is_published ? 'ok' : 'warn'}
                        />
                      </div>
                    </button>
                  </li>
                )
              })}
              {!loaded && <li className="text-xs text-ink-muted">Loading…</li>}
            </ul>
          </div>

          {active ? (
            <div className="min-w-0 space-y-5 rounded-[28px] border border-ink/10 bg-card p-5 shadow-sheet sm:p-6">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="break-words text-base font-medium">{active.name}</h3>
                    <StatusBadge
                      status={active.is_published ? 'published' : 'draft'}
                      tone={active.is_published ? 'ok' : 'warn'}
                    />
                  </div>
                  <p className="mt-1 text-xs text-ink-muted">
                    {active.document_type} · version {active.version}
                    {active.is_published ? ' · locked (published)' : ' · editable draft'}
                  </p>
                </div>
                {canManage && (
                <div className="flex flex-wrap gap-2">
                  {active.is_published ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={cloneToDraft}
                      className={btnSecondary}
                    >
                      Clone to draft
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={saveDraft}
                        className={btnSecondary}
                      >
                        Save draft
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={publish}
                        className={btnPrimary}
                      >
                        Publish
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void remove()}
                    className={btnDanger}
                  >
                    Delete
                  </button>
                </div>
                )}
              </div>

              <div>
                <label htmlFor="template-instructions" className="mb-1 block text-sm font-medium">
                  Instructions
                </label>
                <textarea
                  id="template-instructions"
                  rows={3}
                  disabled={readOnly}
                  value={active.instructions ?? ''}
                  onChange={(e) => patchLocal(active.id, { instructions: e.target.value })}
                  placeholder="Hints for the extractor, e.g. “India GST tax invoice — extract header totals.”"
                  className={`${inputClass} resize-y`}
                />
              </div>

              <div>
                <div className="mb-2 flex items-center justify-between">
                  <h4 className="text-sm font-medium">Fields</h4>
                  {!active.is_published && (
                    <button
                      type="button"
                      onClick={addField}
                      className={`${btnSecondary} nx-btn-sm`}
                    >
                      + Add field
                    </button>
                  )}
                </div>

                {active.fields.length === 0 ? (
                  <EmptyState
                    title="No fields yet"
                    body={
                      active.is_published
                        ? 'This published schema has no fields.'
                        : 'Add the fields your ERP expects, such as invoice_number or total_amount.'
                    }
                    action={
                      active.is_published ? undefined : (
                        <button
                          type="button"
                          onClick={addField}
                          className={btnPrimary}
                        >
                          Add first field
                        </button>
                      )
                    }
                  />
                ) : (
                  <ul className="space-y-3">
                    {active.fields.map((f) => (
                      <li
                        key={f.clientId}
                        className="grid gap-2 rounded-2xl border border-ink/10 bg-paper/50 p-3 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)_auto]"
                      >
                        <label className="text-xs text-ink-muted">
                          <span className="mb-1 block">Name</span>
                          <input
                            disabled={readOnly}
                            value={f.name}
                            onChange={(e) => updateField(f.clientId, 'name', e.target.value)}
                            className={inputClass}
                            placeholder="field_name"
                          />
                        </label>
                        <label className="text-xs text-ink-muted">
                          <span className="mb-1 block">Type</span>
                          <input
                            disabled={readOnly}
                            value={f.type ?? 'string'}
                            onChange={(e) => updateField(f.clientId, 'type', e.target.value)}
                            className={inputClass}
                            placeholder="string"
                          />
                        </label>
                        <div className="flex items-end justify-between gap-3 sm:justify-start">
                          <label className="flex items-center gap-2 pb-2 text-xs text-ink-secondary">
                            <input
                              type="checkbox"
                              disabled={readOnly}
                              checked={!!f.required}
                              onChange={(e) => updateField(f.clientId, 'required', e.target.checked)}
                              className={`h-4 w-4 rounded ${focusRing}`}
                            />
                            Required
                          </label>
                          {!active.is_published && (
                            <button
                              type="button"
                              onClick={() => removeField(f.clientId)}
                              className={`mb-1 rounded-xl px-2 py-1 text-xs font-semibold text-red-600 ${focusRing}`}
                            >
                              Remove
                            </button>
                          )}
                        </div>
                        <label className="text-xs text-ink-muted sm:col-span-3">
                          <span className="mb-1 block">Description</span>
                          <input
                            disabled={readOnly}
                            value={f.description ?? ''}
                            onChange={(e) => updateField(f.clientId, 'description', e.target.value)}
                            className={inputClass}
                            placeholder="What this field means (helps the extractor)"
                          />
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <h4 className="text-sm font-medium">JSON schema preview</h4>
                <p className="mt-1 text-xs text-ink-muted">
                  Illustrative sample values showing the shape of an extraction result.
                </p>
                <pre
                  tabIndex={0}
                  aria-label="Sample JSON output for this schema"
                  className={`mt-2 max-h-64 overflow-auto rounded-2xl border border-ink/10 bg-paper p-3 text-xs font-mono text-ink-secondary ${focusRing}`}
                >
                  {JSON.stringify(preview, null, 2)}
                </pre>
              </div>

              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h4 className="text-sm font-medium">Extraction rules (T3)</h4>
                  {!active.is_published && (
                    <button
                      type="button"
                      onClick={addRule}
                      className={`${btnSecondary} nx-btn-sm`}
                    >
                      + Add rule
                    </button>
                  )}
                </div>
                <p className="mt-1 text-xs text-ink-muted">
                  Regex rules run before the LLM on matching layouts. Save the draft to persist. Published
                  schemas are immutable — clone to edit.
                </p>
                {(active.extraction_rules ?? []).length === 0 ? (
                  <p className="mt-2 text-sm text-ink-muted">
                    No rules yet. Document Memory can also learn rules after successful extracts.
                  </p>
                ) : (
                  <ul className="mt-3 space-y-3">
                    {active.extraction_rules.map((r, i) => (
                      <li
                        key={`rule-${i}`}
                        className="grid gap-2 rounded-2xl border border-ink/10 bg-paper/50 p-3 sm:grid-cols-2"
                      >
                        <label className="text-xs text-ink-muted">
                          <span className="mb-1 block">Field</span>
                          <input
                            disabled={readOnly}
                            value={r.field}
                            onChange={(e) => updateRule(i, 'field', e.target.value)}
                            className={inputClass}
                            placeholder="invoice_number"
                            list={`field-options-${active.id}`}
                          />
                        </label>
                        <label className="text-xs text-ink-muted">
                          <span className="mb-1 block">Capture group</span>
                          <input
                            type="number"
                            min={0}
                            disabled={readOnly}
                            value={r.group ?? 1}
                            onChange={(e) => updateRule(i, 'group', Number(e.target.value) || 0)}
                            className={inputClass}
                          />
                        </label>
                        <label className="text-xs text-ink-muted sm:col-span-2">
                          <span className="mb-1 block">Pattern (regex)</span>
                          <input
                            disabled={readOnly}
                            value={r.pattern}
                            onChange={(e) => updateRule(i, 'pattern', e.target.value)}
                            className={`${inputClass} font-mono text-xs`}
                            placeholder="Invoice\\s*No[:.]?\\s*([A-Z0-9/-]+)"
                          />
                        </label>
                        <label className="text-xs text-ink-muted sm:col-span-2">
                          <span className="mb-1 block">Description (optional)</span>
                          <input
                            disabled={readOnly}
                            value={r.description ?? ''}
                            onChange={(e) => updateRule(i, 'description', e.target.value)}
                            className={inputClass}
                            placeholder="What this rule captures"
                          />
                        </label>
                        {!readOnly && (
                          <div className="sm:col-span-2">
                            <button
                              type="button"
                              onClick={() => removeRule(i)}
                              className={`rounded-xl px-2 py-1 text-xs font-semibold text-red-600 ${focusRing}`}
                            >
                              Remove rule
                            </button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <datalist id={`field-options-${active.id}`}>
                  {active.fields
                    .filter((f) => f.name.trim())
                    .map((f) => (
                      <option key={f.clientId} value={f.name} />
                    ))}
                </datalist>
              </div>
            </div>
          ) : (
            loaded && (
              <EmptyState
                title="Select a template"
                body="Pick a schema from the list to view its fields, instructions, and extraction rules."
              />
            )
          )}
        </div>
      )}
    </div>
  )
}
