'use client'

import { FormEvent, useCallback, useEffect, useState } from 'react'

type Field = {
  name: string
  type?: string
  required?: boolean
  description?: string
}

type Rule = {
  field: string
  pattern: string
  group?: number
  transform?: string | null
  description?: string
}

type Template = {
  id: string
  name: string
  document_type: string
  fields: Field[]
  instructions: string | null
  is_published: boolean
  version: number
  extraction_rules: Rule[]
}

export function TemplatesPanel() {
  const [templates, setTemplates] = useState<Template[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [newName, setNewName] = useState('')
  const [newType, setNewType] = useState('invoice')

  const active = templates.find((t) => t.id === activeId) ?? null

  const load = useCallback(async (seed = false) => {
    setError(null)
    const res = await fetch(`/api/templates${seed ? '?seed=1' : ''}`)
    const data = await res.json()
    if (!res.ok) {
      setError(data?.error?.message ?? 'Failed to load templates')
      return
    }
    setTemplates(data.templates ?? [])
    setActiveId((prev) => {
      if (prev && (data.templates ?? []).some((t: Template) => t.id === prev)) return prev
      return data.templates?.[0]?.id ?? null
    })
  }, [])

  useEffect(() => {
    load(true)
  }, [load])

  async function createTemplate(e: FormEvent) {
    e.preventDefault()
    if (!newName.trim()) return
    setBusy(true)
    setError(null)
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
      await load()
      setActiveId(data.template.id)
    } finally {
      setBusy(false)
    }
  }

  async function saveDraft(patch: Partial<{ fields: Field[]; extraction_rules: Rule[]; name: string; instructions: string }>) {
    if (!active || active.is_published) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/templates/${active.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Save failed')
        return
      }
      setTemplates((list) => list.map((t) => (t.id === data.template.id ? data.template : t)))
    } finally {
      setBusy(false)
    }
  }

  async function publish() {
    if (!active) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/templates/${active.id}/publish`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Publish failed')
        return
      }
      setTemplates((list) => list.map((t) => (t.id === data.template.id ? data.template : t)))
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (!active || !confirm(`Delete template “${active.name}”?`)) return
    setBusy(true)
    try {
      const res = await fetch(`/api/templates/${active.id}`, { method: 'DELETE' })
      if (!res.ok) {
        const data = await res.json()
        setError(data?.error?.message ?? 'Delete failed')
        return
      }
      setActiveId(null)
      await load()
    } finally {
      setBusy(false)
    }
  }

  function updateField(idx: number, key: keyof Field, value: string | boolean) {
    if (!active) return
    const fields = active.fields.map((f, i) => (i === idx ? { ...f, [key]: value } : f))
    setTemplates((list) => list.map((t) => (t.id === active.id ? { ...t, fields } : t)))
  }

  function addField() {
    if (!active) return
    const fields = [...active.fields, { name: 'new_field', type: 'string', required: false, description: '' }]
    setTemplates((list) => list.map((t) => (t.id === active.id ? { ...t, fields } : t)))
  }

  function removeField(idx: number) {
    if (!active) return
    const fields = active.fields.filter((_, i) => i !== idx)
    setTemplates((list) => list.map((t) => (t.id === active.id ? { ...t, fields } : t)))
  }

  return (
    <div className="space-y-4">
      <div className="rounded-[28px] border border-ink/10 bg-card shadow-sheet p-6">
        <p className="text-xs uppercase tracking-[0.22em] text-gold">01 · Schemas</p>
        <h2 className="mt-1 font-display text-3xl tracking-tight">Documents your system expects</h2>
        <p className="mt-2 max-w-2xl text-sm text-ink/70">
          Each schema is one document type: invoice, purchase order, receipt, or KYC. Publish it when the
          field names match what your ERP already stores. A published schema stays fixed so live calls do not drift.
        </p>

        <form onSubmit={createTemplate} className="mt-4 flex flex-wrap items-end gap-2">
          <label className="text-sm">
            <span className="mb-1 block text-ink/70">Name</span>
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="PO / Receipt…"
              className="rounded-2xl border border-ink/15 bg-paper px-3 py-2 text-sm"
            />
          </label>
          <label className="text-sm">
            <span className="mb-1 block text-ink/70">Type</span>
            <select
              value={newType}
              onChange={(e) => setNewType(e.target.value)}
              className="rounded-2xl border border-ink/15 bg-paper px-3 py-2 text-sm"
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
            disabled={busy}
            className="rounded-full bg-ink px-4 py-2 text-sm text-paper disabled:opacity-60"
          >
            Create draft
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => load(true)}
            className="rounded-full border border-ink/15 px-4 py-2 text-sm"
          >
            Seed Invoice + KYC
          </button>
        </form>
        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      </div>

      <div className="grid gap-4 md:grid-cols-[220px_1fr]">
        <div className="rounded-[28px] border border-ink/10 bg-card shadow-sheet p-4">
          <h3 className="text-sm font-medium">Your templates</h3>
          <ul className="mt-2 space-y-1">
            {templates.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => setActiveId(t.id)}
                  className={`w-full rounded-md px-2 py-1.5 text-left text-sm ${
                    t.id === activeId ? 'bg-ink text-paper' : 'hover:bg-paper'
                  }`}
                >
                  <div className="font-medium">{t.name}</div>
                  <div className={`text-xs ${t.id === activeId ? 'text-paper/70' : 'text-ink/50'}`}>
                    {t.document_type} · v{t.version}
                    {t.is_published ? ' · published' : ' · draft'}
                  </div>
                </button>
              </li>
            ))}
            {templates.length === 0 && <li className="text-xs text-ink/50">None yet — seed or create.</li>}
          </ul>
        </div>

        {active && (
          <div className="rounded-[28px] border border-ink/10 bg-card shadow-sheet p-6 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-medium">{active.name}</h3>
                <p className="text-xs text-ink/50">
                  {active.document_type} · version {active.version}
                  {active.is_published ? ' · locked (published)' : ' · draft'}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {!active.is_published && (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => saveDraft({ fields: active.fields, extraction_rules: active.extraction_rules })}
                      className="rounded-full border border-ink/15 px-3 py-1.5 text-sm"
                    >
                      Save draft
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={publish}
                      className="rounded-full bg-ink px-3 py-1.5 text-sm text-paper"
                    >
                      Publish
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={remove}
                  className="rounded-md border border-red-200 px-3 py-1.5 text-sm text-red-700"
                >
                  Delete
                </button>
              </div>
            </div>

            {active.instructions && <p className="text-sm text-ink/70">{active.instructions}</p>}

            <div>
              <div className="mb-2 flex items-center justify-between">
                <h4 className="text-sm font-medium">Fields</h4>
                {!active.is_published && (
                  <button type="button" onClick={addField} className="text-xs text-ink/70 underline">
                    Add field
                  </button>
                )}
              </div>
              <ul className="space-y-2">
                {active.fields.map((f, idx) => (
                  <li key={`${f.name}-${idx}`} className="grid gap-2 sm:grid-cols-[1fr_100px_auto_auto] items-center">
                    <input
                      disabled={active.is_published}
                      value={f.name}
                      onChange={(e) => updateField(idx, 'name', e.target.value)}
                      className="rounded-2xl border border-ink/15 bg-paper px-2 py-1.5 text-sm disabled:opacity-70"
                      placeholder="field_name"
                    />
                    <input
                      disabled={active.is_published}
                      value={f.type ?? 'string'}
                      onChange={(e) => updateField(idx, 'type', e.target.value)}
                      className="rounded-2xl border border-ink/15 bg-paper px-2 py-1.5 text-sm disabled:opacity-70"
                      placeholder="type"
                    />
                    <label className="flex items-center gap-1 text-xs text-ink/70">
                      <input
                        type="checkbox"
                        disabled={active.is_published}
                        checked={!!f.required}
                        onChange={(e) => updateField(idx, 'required', e.target.checked)}
                      />
                      req
                    </label>
                    {!active.is_published && (
                      <button type="button" onClick={() => removeField(idx)} className="text-xs text-red-600">
                        Remove
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>

            <div>
              <h4 className="text-sm font-medium">Extraction rules (T3)</h4>
              <p className="mt-1 text-xs text-ink/50">
                {active.extraction_rules?.length
                  ? `${active.extraction_rules.length} regex rule(s) — used before LLM on matching docs.`
                  : 'No rules yet. After a successful extract, Document Memory auto-learns rules for the next same-layout file.'}
              </p>
              {active.extraction_rules?.length > 0 && (
                <ul className="mt-2 max-h-40 overflow-auto space-y-1 text-xs font-mono text-ink/70">
                  {active.extraction_rules.map((r, i) => (
                    <li key={i}>
                      {r.field}: {r.pattern.slice(0, 80)}
                      {r.pattern.length > 80 ? '…' : ''}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
