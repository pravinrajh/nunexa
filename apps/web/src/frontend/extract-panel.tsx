'use client'

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'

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
    doc_type?: string
    doc_type_confidence?: number
    ocr_page_count?: number
    pages?: Array<{ page_number: number; needs_ocr: boolean; reasons: string[]; pipeline_tier: string }>
  } | null
  preview_markdown: string | null
  detected_fields: DetectedField[] | null
  extracted: Record<string, unknown> | null
  confidence: Record<string, number> | null
  validation?: {
    ok?: boolean
    review_required?: boolean
    manually_corrected?: boolean
    warnings?: string[]
    missing_required?: string[]
  } | null
  custom_field_attempts: Array<{ query: string; found?: boolean; value?: unknown; confidence?: number }> | null
  ocr_engine: string | null
  llm_model_used: string | null
  used_fallback: boolean
  can_reextract?: boolean
  can_retry_parse?: boolean
  retry_count?: number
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

const TOOLS = [
  { id: 'gst', title: 'GST invoice', line: 'GSTIN, invoice number, tax, total' },
  { id: 'invoice', title: 'Invoice', line: 'Vendor, dates, amounts' },
  { id: 'receipt', title: 'Receipt', line: 'Merchant, paid amount, method' },
  { id: 'po', title: 'Purchase order', line: 'PO number, buyer, lines' },
  { id: 'kyc', title: 'KYC', line: 'PAN, Aadhaar, identity fields' },
  { id: 'scan', title: 'Camera scan', line: 'A photo of the paper' },
] as const

type ToolId = (typeof TOOLS)[number]['id']

type HistoryItem = {
  id: string
  fileName: string
  status: string
  createdAt?: string
  pageCount?: number | null
}

export function ExtractPanel({ view = 'studio' }: { view?: 'studio' | 'library' }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const cameraRef = useRef<HTMLInputElement>(null)
  const [tool, setTool] = useState<ToolId>('gst')
  const [dragOver, setDragOver] = useState(false)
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
  const [history, setHistory] = useState<HistoryItem[]>([])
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

  async function saveExtracted(extracted: Record<string, unknown>) {
    if (!job) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/jobs/${job.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ extracted }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Save failed')
        return
      }
      await poll(job.id)
    } catch {
      setError('Save failed')
    } finally {
      setBusy(false)
    }
  }

  async function retryJob(mode: 'retry' | 'reextract' = 'retry') {
    if (!job) return
    setBusy(true)
    setError(null)
    try {
      const selected_fields =
        mode === 'reextract'
          ? Object.entries(selected)
              .filter(([, on]) => on)
              .map(([name]) => name)
          : undefined
      const res = await fetch(`/api/jobs/${job.id}/retry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          selected_fields,
          custom_fields: mode === 'reextract' ? customList : undefined,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Retry failed')
        setBusy(false)
        return
      }
      setJobId(job.id)
      await poll(job.id)
    } catch {
      setError('Retry failed')
      setBusy(false)
    }
  }

  function addCustom() {
    const q = customInput.trim()
    if (!q) return
    setCustomList((prev) => (prev.includes(q) ? prev : [...prev, q]))
    setCustomInput('')
  }

  const activeTool = TOOLS.find((t) => t.id === tool) ?? TOOLS[0]
  const step = !job ? 1 : job.extracted ? 3 : 2

  if (view === 'library') {
    return (
      <div className="space-y-6">
        <section>
          <p className="text-xs uppercase tracking-[0.28em] text-gold">Stored results</p>
          <h1 className="mt-2 font-display text-4xl tracking-tight sm:text-5xl">Documents</h1>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-ink/70">
            The original file is deleted after extract. What stays is the structured result — open any
            row to preview it or download Excel, CSV, Word, or JSON.
          </p>
          {quota && <QuotaNote quota={quota} />}
        </section>
        <DocumentShelf
          history={history}
          onOpen={(item) => {
            setJobId(item.id)
            setBusy(ACTIVE.has(item.status))
          }}
        />
        {job && (
          <WorkSheet
            job={job}
            selected={selected}
            setSelected={setSelected}
            customInput={customInput}
            setCustomInput={setCustomInput}
            customList={customList}
            addCustom={addCustom}
            confirmFields={confirmFields}
            saveExtracted={saveExtracted}
            retryJob={retryJob}
            busy={busy}
          />
        )}
        {error && <p className="text-sm text-red-700">{error}</p>}
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {TOOLS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTool(item.id)}
            className={`rounded-3xl border px-5 py-4 text-left transition ${
              tool === item.id
                ? 'border-ink bg-ink text-paper shadow-sheet'
                : 'border-ink/10 bg-card hover:-translate-y-0.5 hover:border-gold'
            }`}
          >
            <div className="font-display text-2xl tracking-tight">{item.title}</div>
            <div className={`mt-1 text-sm ${tool === item.id ? 'text-paper/70' : 'text-ink/60'}`}>{item.line}</div>
          </button>
        ))}
      </div>

      <section
        onDragOver={(e) => {
          e.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDragOver(false)
          onFile(e.dataTransfer.files?.[0] ?? null)
        }}
        className={`rounded-[32px] border-2 border-dashed bg-card px-6 py-12 text-center shadow-sheet ${
          dragOver ? 'border-gold bg-[#fbf6ec]' : 'border-ink/15'
        }`}
      >
        <p className="text-xs uppercase tracking-[0.28em] text-gold">Step {step} of 3</p>
        <h2 className="mt-2 font-display text-4xl tracking-tight">{activeTool.title}</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-ink/65">
          {step === 1 && 'Drop the file here, or choose it. Nunexa classifies the page before it spends OCR.'}
          {step === 2 && 'Tick the fields you want. Add a name if something is missing.'}
          {step === 3 && 'Download the result. The original file is not kept.'}
        </p>
        <div className="mx-auto mt-6 flex max-w-md items-center justify-between text-[11px] uppercase tracking-[0.16em] text-ink/45">
          <span className={step >= 1 ? 'text-ink' : ''}>1 Drop</span>
          <span className="h-px flex-1 bg-ink/10 mx-3" />
          <span className={step >= 2 ? 'text-ink' : ''}>2 Fields</span>
          <span className="h-px flex-1 bg-ink/10 mx-3" />
          <span className={step >= 3 ? 'text-ink' : ''}>3 Download</span>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,image/png,image/jpeg,image/webp,image/tiff"
          className="hidden"
          onChange={(e) => onFile(e.target.files?.[0] ?? null)}
        />
        <input
          ref={cameraRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => onFile(e.target.files?.[0] ?? null)}
        />
        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => (tool === 'scan' ? cameraRef : inputRef).current?.click()}
            className="rounded-full bg-gold px-6 py-3 text-sm font-medium text-white hover:bg-ink disabled:opacity-60"
          >
            {busy && job?.status !== 'awaiting_selection'
              ? 'Reading the document…'
              : tool === 'scan'
                ? 'Open camera'
                : 'Choose file'}
          </button>
          {tool !== 'scan' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => cameraRef.current?.click()}
              className="rounded-full border border-ink/15 px-5 py-3 text-sm hover:bg-paper disabled:opacity-60"
            >
              Use camera
            </button>
          )}
        </div>
        <p className="mt-4 text-xs text-ink/45">PDF, PNG, JPG, WEBP, TIFF · drag a file onto this sheet</p>
        {quota && (
          <div className="mt-4">
            <QuotaNote quota={quota} />
          </div>
        )}
        {templates.length > 0 && (
          <label className="mt-5 inline-flex items-center gap-2 text-xs text-ink/55">
            Optional saved schema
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
              className="rounded-full border border-ink/15 bg-paper px-3 py-1.5 text-xs text-ink"
            >
              <option value="">Detect fields for me</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {job && (
          <p className="mt-3 text-xs text-ink/50">
            {job.file_name} · {job.status}
            {job.stage ? ` · ${job.stage}` : ''}
            {job.llm_model_used?.startsWith('rules:') ? ' · remembered layout' : ''}
            {job.used_fallback ? ' · fallback model' : ''}
          </p>
        )}
        {error && <p className="mt-3 text-sm text-red-700">{error}</p>}
      </section>

      {job && (
        <WorkSheet
          job={job}
          selected={selected}
          setSelected={setSelected}
          customInput={customInput}
          setCustomInput={setCustomInput}
          customList={customList}
          addCustom={addCustom}
          confirmFields={confirmFields}
          saveExtracted={saveExtracted}
          retryJob={retryJob}
          busy={busy}
        />
      )}

      {history.length > 0 && (
        <section>
          <h3 className="font-display text-2xl tracking-tight">Recent on this account</h3>
          <DocumentShelf
            history={history.slice(0, 6)}
            onOpen={(item) => {
              setJobId(item.id)
              setBusy(ACTIVE.has(item.status))
            }}
          />
        </section>
      )}
    </div>
  )
}

function WorkSheet({
  job,
  selected,
  setSelected,
  customInput,
  setCustomInput,
  customList,
  addCustom,
  confirmFields,
  saveExtracted,
  retryJob,
  busy,
}: {
  job: JobView
  selected: Record<string, boolean>
  setSelected: Dispatch<SetStateAction<Record<string, boolean>>>
  customInput: string
  setCustomInput: (v: string) => void
  customList: string[]
  addCustom: () => void
  confirmFields: () => void
  saveExtracted: (extracted: Record<string, unknown>) => void
  retryJob: (mode?: 'retry' | 'reextract') => void
  busy: boolean
}) {
  const [draft, setDraft] = useState<Record<string, string>>(() => {
    const next: Record<string, string> = {}
    if (job.extracted) {
      for (const [k, v] of Object.entries(job.extracted)) {
        if (k === '_confidence') continue
        next[k] = v == null ? '' : String(v)
      }
    }
    return next
  })

  useEffect(() => {
    const next: Record<string, string> = {}
    if (job.extracted) {
      for (const [k, v] of Object.entries(job.extracted)) {
        if (k === '_confidence') continue
        next[k] = v == null ? '' : String(v)
      }
    }
    setDraft(next)
  }, [job.id, job.extracted, job.status])

  return (
    <div className="space-y-5 rounded-[28px] border border-ink/10 bg-card p-6 shadow-sheet sm:p-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-gold">Result</p>
          <h3 className="font-display text-3xl tracking-tight">{job.file_name}</h3>
        </div>
        {job.classification && (
          <p className="text-sm text-ink/60">
            {job.classification.source_type?.replaceAll('_', ' ')}
            {job.classification.doc_type && job.classification.doc_type !== 'unknown' && (
              <> · {job.classification.doc_type.replaceAll('_', ' ')}</>
            )}
            {job.page_count != null && <> · {job.page_count} page{job.page_count === 1 ? '' : 's'}</>}
            {typeof job.classification.ocr_page_count === 'number' && (
              <> · OCR on {job.classification.ocr_page_count}</>
            )}
          </p>
        )}
      </div>
      {job.error_message && <p className="text-sm text-red-700">{job.error_message}</p>}
      {job.status === 'failed' && (
        <button
          type="button"
          disabled={busy}
          onClick={() => retryJob('retry')}
          className="rounded-full bg-ink px-4 py-2 text-sm text-paper disabled:opacity-60"
        >
          Retry this job
        </button>
      )}
      {job.validation?.warnings && job.validation.warnings.length > 0 && (
        <ul className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 space-y-1">
          {job.validation.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      {job.validation?.missing_required && job.validation.missing_required.length > 0 && (
        <p className="text-sm text-amber-800">
          Needs review — missing required: {job.validation.missing_required.join(', ')}. Fix below or
          re-extract with different fields.
        </p>
      )}

      {job.preview_markdown && (
        <div>
          <h4 className="text-sm font-medium">What Nunexa read</h4>
          <pre className="mt-2 max-h-48 overflow-auto rounded-2xl bg-paper p-4 text-xs whitespace-pre-wrap text-ink/80">
            {job.preview_markdown}
          </pre>
        </div>
      )}

      {job.status === 'awaiting_selection' && job.detected_fields && (
        <div className="space-y-4">
          <h4 className="font-display text-2xl">Keep these fields</h4>
          <ul className="grid gap-2 sm:grid-cols-2">
            {job.detected_fields.map((f) => (
              <li key={f.name}>
                <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-ink/10 bg-paper px-3 py-3 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1 accent-gold"
                    checked={!!selected[f.name]}
                    onChange={(e) => setSelected((s) => ({ ...s, [f.name]: e.target.checked }))}
                  />
                  <span>
                    <span className="font-medium">
                      {f.name.replaceAll('_', ' ')}
                      {f.required ? <span className="text-gold"> *</span> : null}
                      {f.confidence != null && <ConfidenceBadge value={f.confidence} />}
                    </span>
                    <span className="mt-0.5 block text-xs text-ink/50">
                      {f.type}
                      {f.sample ? ` · e.g. ${f.sample}` : ''}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <input
              value={customInput}
              onChange={(e) => setCustomInput(e.target.value)}
              placeholder="A field that was not listed"
              className="min-w-[220px] flex-1 rounded-full border border-ink/15 bg-paper px-4 py-2 text-sm outline-none focus:border-gold"
            />
            <button type="button" onClick={addCustom} className="rounded-full border border-ink/15 px-4 py-2 text-sm">
              Add field
            </button>
          </div>
          {customList.length > 0 && <p className="text-xs text-ink/55">Also search for {customList.join(', ')}</p>}
          <button
            type="button"
            disabled={busy}
            onClick={confirmFields}
            className="rounded-full bg-ink px-5 py-2.5 text-sm text-paper hover:bg-pine disabled:opacity-60"
          >
            Extract selected fields
          </button>
        </div>
      )}

      {job.extracted && ['completed', 'review_required'].includes(job.status) && (
        <div className="space-y-4">
          <h4 className="font-display text-2xl">
            {job.status === 'review_required' ? 'Review & correct' : 'Ready to download'}
          </h4>
          <ul className="divide-y divide-ink/10 rounded-2xl border border-ink/10">
            {Object.keys(draft).map((k) => (
              <li key={k} className="grid gap-2 px-4 py-3 text-sm sm:grid-cols-[160px_1fr_auto] sm:items-center">
                <span className="text-ink/55">
                  {k.replaceAll('_', ' ')}
                  {job.confidence?.[k] != null && <ConfidenceBadge value={job.confidence[k]} />}
                </span>
                <input
                  value={draft[k] ?? ''}
                  onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))}
                  className="w-full rounded-xl border border-ink/15 bg-paper px-3 py-2 text-sm outline-none focus:border-gold"
                />
              </li>
            ))}
          </ul>
          {job.custom_field_attempts && job.custom_field_attempts.length > 0 && (
            <p className="text-xs text-ink/55">
              Extra fields:{' '}
              {job.custom_field_attempts.map((a) => `${a.query} ${a.found ? 'found' : 'not found'}`).join(' · ')}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                const extracted: Record<string, unknown> = {}
                for (const [k, v] of Object.entries(draft)) extracted[k] = v === '' ? null : v
                saveExtracted(extracted)
              }}
              className="rounded-full bg-ink px-4 py-2 text-sm text-paper disabled:opacity-60"
            >
              Save corrections
            </button>
            {job.can_reextract !== false && (
              <button
                type="button"
                disabled={busy}
                onClick={() => retryJob('reextract')}
                className="rounded-full border border-ink/15 px-4 py-2 text-sm disabled:opacity-60"
              >
                Re-extract with new fields
              </button>
            )}
            {(
              [
                ['xlsx', 'Excel'],
                ['csv', 'CSV'],
                ['docx', 'Word'],
                ['json', 'JSON'],
              ] as const
            ).map(([fmt, label]) => (
              <a
                key={fmt}
                className="rounded-full bg-pine px-4 py-2 text-sm text-paper hover:bg-ink"
                href={`/api/jobs/${job.id}/export?format=${fmt}`}
              >
                {label}
              </a>
            ))}
          </div>
          {job.can_reextract !== false && job.detected_fields && (
            <div className="rounded-2xl bg-paper p-4 space-y-3">
              <p className="text-sm text-ink/70">
                Original is kept for a while — change the checklist and re-extract without uploading again.
              </p>
              <ul className="grid gap-2 sm:grid-cols-2">
                {job.detected_fields.map((f) => (
                  <li key={f.name}>
                    <label className="flex items-start gap-2 text-sm">
                      <input
                        type="checkbox"
                        className="mt-1 accent-gold"
                        checked={!!selected[f.name]}
                        onChange={(e) => setSelected((s) => ({ ...s, [f.name]: e.target.checked }))}
                      />
                      <span>{f.name.replaceAll('_', ' ')}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function DocumentShelf({
  history,
  onOpen,
}: {
  history: HistoryItem[]
  onOpen: (item: HistoryItem) => void
}) {
  if (history.length === 0) {
    return (
      <p className="rounded-[28px] border border-dashed border-ink/15 bg-card px-6 py-10 text-center text-sm text-ink/60">
        Nothing stored yet. Extract a document in the studio and it will appear here.
      </p>
    )
  }
  return (
    <ul className="mt-4 grid gap-3 sm:grid-cols-2">
      {history.map((item) => (
        <li key={item.id}>
          <button
            type="button"
            onClick={() => onOpen(item)}
            className="flex w-full items-start justify-between gap-3 rounded-3xl border border-ink/10 bg-card px-5 py-4 text-left hover:border-gold"
          >
            <span>
              <span className="block font-medium">{item.fileName}</span>
              <span className="mt-1 block text-xs text-ink/50">
                {item.status.replaceAll('_', ' ')}
                {item.pageCount != null ? ` · ${item.pageCount} page${item.pageCount === 1 ? '' : 's'}` : ''}
                {item.createdAt ? ` · ${new Date(item.createdAt).toLocaleDateString()}` : ''}
              </span>
            </span>
            <span className="text-xs uppercase tracking-[0.16em] text-gold">Open</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

function QuotaNote({
  quota,
}: {
  quota: {
    free_used: number
    free_limit: number
    checkout_required?: boolean
    pages_remaining?: number
    mode?: string
    plan_code?: string
  }
}) {
  return (
    <p className="text-xs text-ink/50">
      {quota.mode === 'paid_pages'
        ? `${quota.plan_code}: ${quota.pages_remaining} pages left`
        : `Free extracts used ${quota.free_used} of ${quota.free_limit}`}
      {quota.checkout_required ? ' · open Business to add pages' : ''}
    </p>
  )
}

function ConfidenceBadge({ value }: { value: number }) {
  const pct = Math.round(value * 100)
  const low = value < 0.7
  return (
    <span
      className={`ml-2 rounded-full px-2 py-0.5 text-[10px] font-medium ${
        low ? 'bg-amber-100 text-amber-800' : 'bg-[#e7d3ae] text-ink'
      }`}
      title="Confidence"
    >
      {pct}%
    </span>
  )
}
