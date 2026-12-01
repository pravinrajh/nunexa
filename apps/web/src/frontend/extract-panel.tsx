'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

type DetectedField = {
  name: string
  type?: string
  required?: boolean
  description?: string
  sample?: string | null
  confidence?: number
}

type JobView = {
  id: string
  status: string
  stage: string | null
  file_name: string
  page_count: number | null
  classification: {
    source_type?: string
    ocr_page_count?: number
    pages?: Array<{ page_number: number; needs_ocr: boolean; reasons: string[]; pipeline_tier: string }>
  } | null
  preview_markdown: string | null
  detected_fields: DetectedField[] | null
  extracted: Record<string, unknown> | null
  confidence: Record<string, number> | null
  custom_field_attempts: Array<{ query: string; found?: boolean; value?: unknown; confidence?: number }> | null
  ocr_engine: string | null
  llm_model_used: string | null
  used_fallback: boolean
  error_message: string | null
  total_processing_ms: number | null
}

const ACTIVE = new Set([
  'queued',
  'processing',
  'classifying',
  'parsing',
  'queued_extract',
  'extracting',
])

export function ExtractPanel() {
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [jobId, setJobId] = useState<string | null>(null)
  const [job, setJob] = useState<JobView | null>(null)
  const [selected, setSelected] = useState<Record<string, boolean>>({})
  const [customInput, setCustomInput] = useState('')
  const [customList, setCustomList] = useState<string[]>([])
  const [quota, setQuota] = useState<{
    free_used: number
    free_limit: number
    checkout_required?: boolean
    pages_remaining?: number
    mode?: string
    plan_code?: string
  } | null>(null)
  const [history, setHistory] = useState<Array<{ id: string; fileName: string; status: string }>>([])
  const [templates, setTemplates] = useState<Array<{ id: string; name: string; document_type: string; fields: DetectedField[] }>>([])
  const [templateId, setTemplateId] = useState('')

  const poll = useCallback(async (id: string) => {
    const res = await fetch(`/api/jobs/${id}`)
    const data = await res.json()
    if (!res.ok) {
      setError(data?.error?.message ?? 'Failed to load job')
      return null
    }
    setJob(data)
    if (data.status === 'awaiting_selection' && data.detected_fields) {
      setSelected((prev) => {
        if (Object.keys(prev).length) return prev
        const next: Record<string, boolean> = {}
        for (const f of data.detected_fields as DetectedField[]) {
          next[f.name] = true
        }
        return next
      })
    }
    return data as JobView
  }, [])

  const loadHistory = useCallback(async () => {
    const res = await fetch('/api/jobs')
    if (!res.ok) return
    const data = await res.json()
    setHistory(data.jobs ?? [])
    if (data.quota) setQuota(data.quota)
  }, [])

  const loadTemplates = useCallback(async () => {
    const res = await fetch('/api/templates?seed=1')
    if (!res.ok) return
    const data = await res.json()
    setTemplates(data.templates ?? [])
  }, [])

  useEffect(() => {
    loadHistory()
    loadTemplates()
  }, [loadHistory, loadTemplates])

  useEffect(() => {
    if (!jobId) return
    let cancelled = false
    const tick = async () => {
      const data = await poll(jobId)
      if (cancelled || !data) return
      if (ACTIVE.has(data.status)) {
        window.setTimeout(tick, 1500)
      } else {
        setBusy(false)
        loadHistory()
      }
    }
    tick()
    return () => {
      cancelled = true
    }
  }, [jobId, poll, loadHistory])

  async function onFile(file: File | null) {
    if (!file) return
    setError(null)
    setBusy(true)
    setJob(null)
    setJobId(null)
    setSelected({})
    setCustomList([])
    try {
      const body = new FormData()
      body.append('file', file)
      if (templateId) body.append('template_id', templateId)
      const res = await fetch('/api/jobs', { method: 'POST', body })
      const data = await res.json()
      if (!res.ok) {
        const msg = data?.error?.message ?? 'Upload failed'
        setError(
          data?.error?.checkout
            ? `${msg} Open Settings → Billing to buy a page pack (test mode works without Razorpay keys).`
            : msg,
        )
        setBusy(false)
        return
      }
      setJobId(data.job_id)
    } catch {
      setError('Upload failed')
      setBusy(false)
    }
  }

  async function confirmFields() {
    if (!job) return
    const selected_fields = Object.entries(selected)
      .filter(([, on]) => on)
      .map(([name]) => name)
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/jobs/${job.id}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          selected_fields,
          custom_fields: customList,
          template_id: templateId || undefined,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Confirm failed')
        setBusy(false)
        return
      }
      setJobId(job.id)
      await poll(job.id)
    } catch {
      setError('Confirm failed')
      setBusy(false)
    }
  }

  function addCustom() {
    const q = customInput.trim()
    if (!q) return
    setCustomList((prev) => (prev.includes(q) ? prev : [...prev, q]))
    setCustomInput('')
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-zinc-200 bg-white p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-medium">Extract</h2>
            <p className="mt-1 text-sm text-zinc-600">
              Upload → preview → select fields → rules (T3) then AI. Export CSV / Excel / DOC.
            </p>
          </div>
          {quota && (
            <p className="text-xs text-zinc-500">
              {quota.mode === 'paid_pages'
                ? `${quota.plan_code}: ${quota.pages_remaining} pages left`
                : `Free used ${quota.free_used}/${quota.free_limit}`}
              {quota.checkout_required ? ' · upgrade needed' : ''}
            </p>
          )}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <label className="text-sm text-zinc-600">
            Template{' '}
            <select
              value={templateId}
              onChange={(e) => {
                const id = e.target.value
                setTemplateId(id)
                const tmpl = templates.find((t) => t.id === id)
                if (tmpl?.fields?.length) {
                  const next: Record<string, boolean> = {}
                  for (const f of tmpl.fields) next[f.name] = true
                  setSelected(next)
                }
              }}
              className="ml-1 rounded-md border border-zinc-300 px-2 py-1.5 text-sm"
            >
              <option value="">Auto-detect (B2C)</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.document_type})
                </option>
              ))}
            </select>
          </label>
          <input
            ref={inputRef}
            type="file"
            accept="application/pdf,image/png,image/jpeg,image/webp,image/tiff"
            capture="environment"
            className="hidden"
            onChange={(e) => onFile(e.target.files?.[0] ?? null)}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
            className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-60"
          >
            {busy && job?.status !== 'awaiting_selection' ? 'Processing…' : 'Upload / camera'}
          </button>
          {job && (
            <span className="text-xs text-zinc-500">
              {job.status}
              {job.stage ? ` · ${job.stage}` : ''}
              {job.llm_model_used ? ` · ${job.llm_model_used}` : ''}
              {job.llm_model_used?.startsWith('rules:') ? ' · no AI' : ''}
              {job.used_fallback ? ' · fallback' : ''}
            </span>
          )}
        </div>
        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      </div>

      {job && (
        <div className="rounded-xl border border-zinc-200 bg-white p-6 space-y-4">
          <h3 className="font-medium">{job.file_name}</h3>
          {job.error_message && <p className="text-sm text-red-600">{job.error_message}</p>}

          {job.classification && (
            <p className="text-sm text-zinc-600">
              Source <code className="rounded bg-zinc-100 px-1">{job.classification.source_type}</code>
              {job.page_count != null && <> · {job.page_count} page(s)</>}
              {job.ocr_engine && <> · {job.ocr_engine}</>}
            </p>
          )}

          {job.preview_markdown && (
            <div>
              <h4 className="text-sm font-medium">Preview</h4>
              <pre className="mt-2 max-h-48 overflow-auto rounded-lg border border-zinc-100 bg-zinc-50 p-3 text-xs whitespace-pre-wrap">
                {job.preview_markdown}
              </pre>
            </div>
          )}

          {job.status === 'awaiting_selection' && job.detected_fields && (
            <div className="space-y-3">
              <h4 className="text-sm font-medium">Select fields</h4>
              <ul className="space-y-2">
                {job.detected_fields.map((f) => (
                  <li key={f.name} className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={!!selected[f.name]}
                      onChange={(e) => setSelected((s) => ({ ...s, [f.name]: e.target.checked }))}
                    />
                    <div>
                      <div className="font-medium">
                        {f.name}
                        {f.required ? <span className="text-red-500"> *</span> : null}
                        {f.confidence != null && (
                          <ConfidenceBadge value={f.confidence} />
                        )}
                      </div>
                      <div className="text-xs text-zinc-500">
                        {f.type}
                        {f.sample ? ` · e.g. ${f.sample}` : ''}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>

              <div className="flex flex-wrap gap-2">
                <input
                  value={customInput}
                  onChange={(e) => setCustomInput(e.target.value)}
                  placeholder="Custom field name (AI will search)"
                  className="min-w-[220px] flex-1 rounded-md border border-zinc-300 px-3 py-2 text-sm"
                />
                <button
                  type="button"
                  onClick={addCustom}
                  className="rounded-md border border-zinc-200 px-3 py-2 text-sm"
                >
                  Add
                </button>
              </div>
              {customList.length > 0 && (
                <p className="text-xs text-zinc-500">Custom: {customList.join(', ')}</p>
              )}

              <button
                type="button"
                disabled={busy}
                onClick={confirmFields}
                className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
              >
                Extract selected fields
              </button>
            </div>
          )}

          {job.extracted && (
            <div className="space-y-3">
              <h4 className="text-sm font-medium">Extracted</h4>
              <ul className="space-y-1 text-sm">
                {Object.entries(job.extracted)
                  .filter(([k]) => k !== '_confidence')
                  .map(([k, v]) => (
                    <li key={k} className="flex flex-wrap items-baseline gap-2">
                      <span className="font-medium text-zinc-800">{k}</span>
                      <span className="text-zinc-600">{v == null ? '—' : String(v)}</span>
                      {job.confidence?.[k] != null && <ConfidenceBadge value={job.confidence[k]} />}
                    </li>
                  ))}
              </ul>
              {job.custom_field_attempts && job.custom_field_attempts.length > 0 && (
                <div className="text-xs text-zinc-500">
                  Custom attempts:{' '}
                  {job.custom_field_attempts.map((a) => `${a.query}:${a.found ? 'found' : 'missed'}`).join(', ')}
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                {(['json', 'csv', 'xlsx', 'docx'] as const).map((fmt) => (
                  <a
                    key={fmt}
                    className="rounded-md border border-zinc-200 px-3 py-1.5 text-xs font-medium hover:bg-zinc-50"
                    href={`/api/jobs/${job.id}/export?format=${fmt}`}
                  >
                    Download {fmt.toUpperCase()}
                  </a>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {history.length > 0 && (
        <div className="rounded-xl border border-zinc-200 bg-white p-6">
          <h3 className="text-sm font-medium">History</h3>
          <ul className="mt-2 space-y-1 text-sm text-zinc-600">
            {history.slice(0, 10).map((h) => (
              <li key={h.id}>
                <button
                  type="button"
                  className="text-left hover:underline"
                  onClick={() => {
                    setJobId(h.id)
                    setBusy(ACTIVE.has(h.status))
                  }}
                >
                  {h.fileName} · {h.status}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

function ConfidenceBadge({ value }: { value: number }) {
  const pct = Math.round(value * 100)
  const low = value < 0.7
  return (
    <span
      className={`ml-1 rounded px-1.5 py-0.5 text-[10px] font-medium ${
        low ? 'bg-amber-100 text-amber-800' : 'bg-zinc-100 text-zinc-600'
      }`}
      title="Confidence"
    >
      {pct}%
    </span>
  )
}
