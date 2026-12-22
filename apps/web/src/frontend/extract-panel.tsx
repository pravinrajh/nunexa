'use client'

import { useSession } from 'next-auth/react'
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react'
import {
  btnAccent,
  btnDanger,
  btnGhost,
  btnPrimary,
  btnSecondary,
  ConfirmDialog,
  EmptyState,
  focusRing,
  inputClass,
  LiveRegion,
  SectionCard,
  StageTimeline,
  StatusBadge,
} from './ui'
import { SlidingChipRow } from './sliding-chip-row'
import {
  CoachPulse,
  DropCoach,
  FingerPointer,
  TadaBanner,
  useCoach,
} from './coach'
import { ShotDropCourt, type ShotDropHandle } from './shot-drop'
import { CameraCapture } from './camera-capture'
import { KpiIcon, type KpiIconKey } from './kpi-icons'
import {
  buildHighlightTerms,
  ComparatorShell,
  DocumentSourcePane,
  FieldLegendDot,
  type LocalDocPreview,
} from './document-comparator'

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
  mime_type?: string | null
  page_count: number | null
  content_sha256?: string | null
  classification: {
    doc_type?: string
    source_type?: string
    doc_type_confidence?: number
    ocr_page_count?: number
    pages?: Array<{ page_number: number; needs_ocr: boolean; reasons: string[]; pipeline_tier: string }>
  } | null
  preview_markdown: string | null
  detected_fields: DetectedField[] | null
  selected_fields?: Array<{ name: string }> | null
  extracted: Record<string, unknown> | null
  confidence: Record<string, unknown> | null
  /** Optional top-level validation payload, when the API provides one. */
  validation?: unknown
  validation_issues?: unknown
  business_duplicate?: {
    prior_job_id: string
    prior_file_name: string
    prior_created_at?: string
    match?: string
    invoice_number?: string
    message: string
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
  original_deleted_at?: string | null
}

type BatchItem = {
  key: string
  fileName: string
  status: 'pending' | 'uploading' | 'queued' | 'error'
  jobId?: string
  error?: string
  duplicateOf?: string
}

type Quota = {
  free_used: number
  free_reserved?: number
  free_limit: number
  checkout_required?: boolean
  pages_remaining?: number
  subscription_pages_remaining?: number
  pack_pages_remaining?: number
  reserved_pages?: number
  subscription_status?: string | null
  mode?: string
  plan_code?: string
}

type Template = {
  id: string
  name: string
  document_type: string
  fields: DetectedField[]
  published?: boolean
  is_published?: boolean
  status?: string
}

type HistoryItem = {
  id: string
  fileName: string
  status: string
  createdAt?: string
  pageCount?: number | null
}

type UploadFileView = {
  key: string
  fileName: string
  status: 'waiting' | 'uploading' | 'reading' | 'ready' | 'error'
  detail: string
}

const ACTIVE = new Set([
  'uploading',
  'queued',
  'processing',
  'classifying',
  'parsing',
  'queued_extract',
  'extracting',
])

const CANCELABLE = new Set(['queued', 'awaiting_selection', 'queued_extract'])
const FAILED_STATES = new Set(['failed', 'canceled', 'cancelled'])

const TOOLS = [
  { id: 'gst', title: 'GST invoice', line: 'GSTIN, invoice number, tax, total', icon: 'assets' as KpiIconKey },
  { id: 'invoice', title: 'Invoice', line: 'Vendor, dates, amounts', icon: 'box' as KpiIconKey },
  { id: 'receipt', title: 'Receipt', line: 'Merchant, paid amount, method', icon: 'check' as KpiIconKey },
  { id: 'po', title: 'Purchase order', line: 'PO number, buyer, lines', icon: 'stock' as KpiIconKey },
  { id: 'kyc', title: 'KYC', line: 'PAN, Aadhaar, identity fields', icon: 'users' as KpiIconKey },
  { id: 'scan', title: 'Camera scan', line: 'A photo of the paper', icon: 'drop' as KpiIconKey },
] as const

type ToolId = (typeof TOOLS)[number]['id']

/** Tool card → preferred template document_type. `scan` has no preference. */
const TOOL_DOC_TYPE: Partial<Record<ToolId, string>> = {
  gst: 'invoice',
  invoice: 'invoice',
  po: 'po',
  receipt: 'receipt',
  kyc: 'kyc',
}

const STEP_LABELS = ['1 Drop', '2 Fields', '3 Download'] as const

/* ---------------------------------- helpers --------------------------------- */

// Loose JSON helper for heterogeneous job/template API payloads.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function readJson(res: Response): Promise<any> {
  try {
    return await res.json()
  } catch {
    return null
  }
}

function isPublished(t: Template): boolean {
  return t.published === true || t.is_published === true || t.status === 'published'
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Only plain numeric field scores are usable; `_meta`, `_validation`, etc. are ignored. */
function fieldScore(confidence: Record<string, unknown> | null | undefined, key: string): number | null {
  if (!confidence || key.startsWith('_')) return null
  const v = confidence[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

type ValidationIssue = { field?: string; message: string; severity?: string }

function normalizeValidation(raw: unknown, field?: string): ValidationIssue[] {
  if (raw == null || raw === false || raw === true) return []
  if (typeof raw === 'string') return raw.trim() ? [{ field, message: raw }] : []
  if (Array.isArray(raw)) return raw.flatMap((item) => normalizeValidation(item, field))
  if (isRecord(raw)) {
    if (
      Array.isArray(raw.issues) ||
      Array.isArray(raw.warnings) ||
      Array.isArray(raw.missing_required) ||
      Array.isArray(raw.fields)
    ) {
      // Combined payload: deep GST/India checks (`issues`, `fields`) + review checks (`warnings`, `missing_required`).
      const out: ValidationIssue[] = [
        ...normalizeValidation(raw.issues, field),
        ...normalizeValidation(raw.warnings, field),
        ...(Array.isArray(raw.missing_required)
          ? raw.missing_required
              .filter((n): n is string => typeof n === 'string')
              .map((n) => ({ field: n, message: 'Required field is missing' }))
          : []),
        ...(Array.isArray(raw.fields)
          ? raw.fields.flatMap((fr) =>
              isRecord(fr) && fr.valid === false && typeof fr.message === 'string' && fr.message
                ? [{ field: typeof fr.field === 'string' ? fr.field : field, message: fr.message }]
                : [],
            )
          : []),
      ]
      return out
    }
    const msg = [raw.message, raw.error, raw.issue, raw.reason, raw.detail].find(
      (m): m is string => typeof m === 'string' && m.trim().length > 0,
    )
    if (msg) {
      const f = [raw.field, raw.name, raw.key].find((x): x is string => typeof x === 'string') ?? field
      const sev = [raw.severity, raw.level].find((x): x is string => typeof x === 'string')
      return [{ field: f, message: msg, severity: sev }]
    }
    // Map form: { field_name: "message" | ["message", ...] }
    return Object.entries(raw).flatMap(([k, v]) =>
      typeof v === 'string' || Array.isArray(v) || isRecord(v) ? normalizeValidation(v, k) : [],
    )
  }
  return []
}

function collectValidation(job: JobView): ValidationIssue[] {
  const fromTop = [
    ...normalizeValidation(job.validation),
    ...normalizeValidation(job.validation_issues),
  ]
  const all = fromTop.length ? fromTop : normalizeValidation(job.confidence?._validation)
  // Worker folds deep-check messages into `warnings` too; show each message once.
  const seen = new Set<string>()
  return all.filter((it) => {
    const key = it.message.trim().toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Review-required metadata written by the worker / PATCH validation (`missing_required`, `review_required`). */
function reviewMeta(raw: unknown): { missingRequired: string[]; reviewRequired: boolean } {
  if (!isRecord(raw)) return { missingRequired: [], reviewRequired: false }
  const missing = Array.isArray(raw.missing_required)
    ? raw.missing_required.filter((n): n is string => typeof n === 'string')
    : []
  return { missingRequired: missing, reviewRequired: raw.review_required === true }
}

function displayValue(v: unknown): string {
  if (v == null) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  try {
    return JSON.stringify(v)
  } catch {
    return String(v)
  }
}

function isEditable(v: unknown): boolean {
  return v == null || ['string', 'number', 'boolean'].includes(typeof v)
}

function humanize(s: string): string {
  return s.replaceAll('_', ' ')
}

function statusTone(status: string): 'neutral' | 'ok' | 'warn' | 'error' {
  if (status === 'completed' || status === 'done' || status === 'succeeded') return 'ok'
  if (FAILED_STATES.has(status)) return 'error'
  if (status === 'awaiting_selection' || status === 'review_required') return 'warn'
  return 'neutral'
}

/* --------------------------------- component -------------------------------- */

export function ExtractPanel({
  view = 'studio',
  openJobId,
  onOpenDocuments,
}: {
  view?: 'studio' | 'library'
  /** When set (e.g. from Review Center), open this job. */
  openJobId?: string | null
  onOpenDocuments?: () => void
}) {
  const { data: session, status: sessionStatus } = useSession()
  const sessionKey = session?.user?.id ?? 'guest'
  const sessionKeyRef = useRef(sessionKey)
  sessionKeyRef.current = sessionKey
  const coach = useCoach()
  const [tadaOpen, setTadaOpen] = useState(true)

  const inputRef = useRef<HTMLInputElement>(null)
  const cameraRef = useRef<HTMLInputElement>(null)
  const activeJobRef = useRef<string | null>(null)
  const sheetRef = useRef<HTMLDivElement>(null)
  const shotRef = useRef<ShotDropHandle>(null)
  const [cameraOpen, setCameraOpen] = useState(false)

  const [tool, setTool] = useState<ToolId>('gst')
  const [dragOver, setDragOver] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [jobId, setJobId] = useState<string | null>(null)
  const [job, setJob] = useState<JobView | null>(null)
  const [selected, setSelected] = useState<Record<string, boolean>>({})
  const [customInput, setCustomInput] = useState('')
  const [customList, setCustomList] = useState<string[]>([])
  const [quota, setQuota] = useState<Quota | null>(null)
  const [history, setHistory] = useState<HistoryItem[]>([])
  const [historyLoaded, setHistoryLoaded] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [templates, setTemplates] = useState<Template[]>([])
  const [templateId, setTemplateId] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [saving, setSaving] = useState(false)
  const [localPreview, setLocalPreview] = useState<LocalDocPreview | null>(null)
  const [batchQueue, setBatchQueue] = useState<BatchItem[]>([])
  const [uploadDuplicateNotice, setUploadDuplicateNotice] = useState<string | null>(null)

  // Library filters
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [shelfMode, setShelfMode] = useState<'cards' | 'table'>('table')

  const clearLocalPreview = useCallback(() => {
    setLocalPreview((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url)
      return null
    })
  }, [])

  const poll = useCallback(async (id: string) => {
    try {
      const res = await fetch(`/api/jobs/${id}`)
      const data = await readJson(res)
      if (activeJobRef.current !== id) return null
      if (!res.ok || !data) {
        setError(
          res.status === 401
            ? 'Sign in to view this document.'
            : (data?.error?.message ?? 'Failed to load job'),
        )
        return null
      }
      setJob(data)
      if (data.status === 'awaiting_selection' && data.detected_fields) {
        setSelected((prev) => {
          if (Object.keys(prev).length) return prev
          const next: Record<string, boolean> = {}
          for (const f of data.detected_fields as DetectedField[]) next[f.name] = true
          return next
        })
      }
      if (
        (data.status === 'completed' || data.status === 'review_required') &&
        Array.isArray(data.selected_fields)
      ) {
        // Seed the re-extract checklist with the fields used last time.
        setSelected((prev) => {
          if (Object.keys(prev).length) return prev
          const next: Record<string, boolean> = {}
          for (const f of data.selected_fields as Array<{ name?: string } | string>) {
            const name = typeof f === 'string' ? f : f?.name
            if (name) next[name] = true
          }
          return next
        })
      }
      return data as JobView
    } catch {
      if (activeJobRef.current === id) setError('Failed to load job')
      return null
    }
  }, [])

  const loadHistory = useCallback(async () => {
    const key = sessionKey
    try {
      const res = await fetch('/api/jobs')
      if (sessionKeyRef.current !== key) return
      if (res.status === 401) {
        // Guest / expired session: stay quiet, show an empty library.
        setHistory([])
        setHistoryError(null)
        setHistoryLoaded(true)
        return
      }
      const data = await readJson(res)
      if (sessionKeyRef.current !== key) return
      if (!res.ok || !data) {
        setHistoryError(data?.error?.message ?? 'Could not load your documents.')
        setHistoryLoaded(true)
        return
      }
      setHistory(data.jobs ?? [])
      if (data.quota) setQuota(data.quota)
      setHistoryError(null)
      setHistoryLoaded(true)
    } catch {
      if (sessionKeyRef.current !== key) return
      setHistoryError('Could not load your documents.')
      setHistoryLoaded(true)
    }
  }, [sessionKey])

  const loadTemplates = useCallback(async () => {
    const key = sessionKey
    try {
      const res = await fetch('/api/templates?seed=1')
      if (!res.ok) return // 401 for guests is expected; templates are optional
      const data = await readJson(res)
      if (sessionKeyRef.current !== key) return
      setTemplates(data?.templates ?? [])
    } catch {
      /* templates are optional */
    }
  }, [sessionKey])

  // Refetch (and reset per-account state) whenever the signed-in identity changes.
  useEffect(() => {
    if (sessionStatus === 'loading') return
    setHistory([])
    setHistoryLoaded(false)
    setHistoryError(null)
    setTemplates([])
    setTemplateId('')
    setQuota(null)
    setJob(null)
    setJobId(null)
    setSelected({})
    setCustomInput('')
    setCustomList([])
    setBusy(false)
    setError(null)
    setNotice(null)
    setBatchQueue([])
    setUploadDuplicateNotice(null)
    clearLocalPreview()
    void loadHistory()
    void loadTemplates()
  }, [sessionKey, sessionStatus, loadHistory, loadTemplates, clearLocalPreview])

  // Tool → preferred template (prefer published). Only sets `templateId`.
  useEffect(() => {
    const docType = TOOL_DOC_TYPE[tool]
    if (!docType) return
    const matches = templates.filter((t) => t.document_type === docType)
    setTemplateId((current) => {
      if (matches.length === 0) {
        const cur = templates.find((t) => t.id === current)
        return cur && cur.document_type !== docType ? '' : current
      }
      if (matches.some((t) => t.id === current)) return current
      return (matches.find(isPublished) ?? matches[0]).id
    })
  }, [tool, templates])

  useEffect(() => {
    activeJobRef.current = jobId
    if (!jobId) return
    let cancelled = false
    let timer: number | undefined
    const tick = async () => {
      const data = await poll(jobId)
      if (cancelled) return
      if (!data) {
        setBusy(false)
        return
      }
      if (ACTIVE.has(data.status)) {
        timer = window.setTimeout(tick, 1500)
      } else {
        setBusy(false)
        void loadHistory()
      }
    }
    void tick()
    return () => {
      cancelled = true
      if (timer) window.clearTimeout(timer)
    }
  }, [jobId, poll, loadHistory])

  function resetWork() {
    setJob(null)
    setJobId(null)
    setSelected({})
    setCustomInput('')
    setCustomList([])
    setError(null)
    setNotice(null)
    setBatchQueue([])
    setUploadDuplicateNotice(null)
    setBusy(false)
    clearLocalPreview()
  }

  async function uploadOne(
    file: File,
    captureSource: 'upload' | 'camera',
    batchKey?: string,
  ): Promise<{ jobId: string; duplicateOf?: string } | null> {
    const body = new FormData()
    body.append('file', file)
    body.append('capture_source', captureSource)
    if (templateId) body.append('template_id', templateId)
    const res = await fetch('/api/jobs', { method: 'POST', body })
    const data = await readJson(res)
    if (!res.ok || !data) {
      const msg =
        res.status === 401
          ? 'Sign in to upload documents.'
          : (data?.error?.message ?? 'Upload failed')
      const full = data?.error?.checkout
        ? `${msg} Open Business → Billing to purchase a page pack or plan.`
        : msg
      if (batchKey) {
        setBatchQueue((prev) =>
          prev.map((item) =>
            item.key === batchKey ? { ...item, status: 'error', error: full } : item,
          ),
        )
      } else {
        setError(full)
      }
      return null
    }
    const duplicateOf =
      typeof data.duplicate_warning?.prior_job_id === 'string'
        ? data.duplicate_warning.prior_job_id
        : undefined
    if (batchKey) {
      setBatchQueue((prev) =>
        prev.map((item) =>
          item.key === batchKey
            ? { ...item, status: 'queued', jobId: data.job_id, duplicateOf }
            : item,
        ),
      )
    }
    return { jobId: data.job_id as string, duplicateOf }
  }

  async function onFiles(files: FileList | File[] | null, captureSource: 'upload' | 'camera' = 'upload') {
    // Allow picking the same file again.
    if (inputRef.current) inputRef.current.value = ''
    if (cameraRef.current) cameraRef.current.value = ''
    const list = files ? Array.from(files).filter(Boolean) : []
    if (list.length === 0) return

    resetWork()
    setBusy(true)

    if (list.length === 1) {
      const file = list[0]
      setLocalPreview({
        url: URL.createObjectURL(file),
        mimeType: file.type || 'application/octet-stream',
        fileName: file.name,
      })
      try {
        const result = await uploadOne(file, captureSource)
        if (!result) {
          setBusy(false)
          clearLocalPreview()
          return
        }
        if (result.duplicateOf) {
          setUploadDuplicateNotice(
            `This file matches a previous upload (${result.duplicateOf}). Processing continues — review before paying.`,
          )
        }
        setJobId(result.jobId)
        void loadHistory()
      } catch {
        setError('Upload failed')
        setBusy(false)
        clearLocalPreview()
      }
      return
    }

    const queue: BatchItem[] = list.map((file, i) => ({
      key: `${Date.now()}-${i}-${file.name}`,
      fileName: file.name,
      status: 'pending',
    }))
    setBatchQueue(queue)
    setLocalPreview({
      url: URL.createObjectURL(list[0]),
      mimeType: list[0].type || 'application/octet-stream',
      fileName: list[0].name,
    })
    setNotice(`Uploading ${list.length} files…`)

    let firstJobId: string | null = null
    let dupCount = 0
    try {
      for (let i = 0; i < list.length; i++) {
        const key = queue[i].key
        setBatchQueue((prev) =>
          prev.map((item) => (item.key === key ? { ...item, status: 'uploading' } : item)),
        )
        const result = await uploadOne(list[i], captureSource, key)
        if (result?.duplicateOf) dupCount += 1
        if (result && !firstJobId) firstJobId = result.jobId
      }
      if (firstJobId) {
        setJobId(firstJobId)
        setNotice(
          dupCount > 0
            ? `Queued ${list.length} files (${dupCount} possible duplicate${dupCount === 1 ? '' : 's'}). Showing the first.`
            : `Queued ${list.length} files. Showing the first — open others from Recent.`,
        )
        void loadHistory()
      } else {
        setError('None of the files could be uploaded.')
        setBusy(false)
        clearLocalPreview()
      }
    } catch {
      setError('Bulk upload failed')
      setBusy(false)
      clearLocalPreview()
    }
  }

  async function onFile(file: File | null, captureSource: 'upload' | 'camera' = 'upload') {
    await onFiles(file ? [file] : null, captureSource)
  }

  /** Commits the pending custom-field text. Returns the resulting list. */
  function addCustom(): string[] {
    const q = customInput.trim()
    if (!q) return customList
    const next = customList.includes(q) ? customList : [...customList, q]
    setCustomList(next)
    setCustomInput('')
    return next
  }

  function removeCustom(q: string) {
    setCustomList((prev) => prev.filter((x) => x !== q))
  }

  async function confirmFields() {
    if (!job) return
    const custom_fields = addCustom()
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
          custom_fields,
          template_id: templateId || undefined,
        }),
      })
      const data = await readJson(res)
      if (!res.ok) {
        setError(data?.error?.message ?? 'Confirm failed')
        setBusy(false)
        return
      }
      setJobId(job.id)
      const next = await poll(job.id)
      if (next && !ACTIVE.has(next.status)) setBusy(false)
    } catch {
      setError('Confirm failed')
      setBusy(false)
    }
  }

  async function retryJob(mode: 'retry' | 'reextract' = 'retry') {
    if (!job) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const selected_fields =
        mode === 'reextract'
          ? Object.entries(selected)
              .filter(([, on]) => on)
              .map(([name]) => name)
          : undefined
      const custom_fields = mode === 'reextract' ? addCustom() : undefined
      const res = await fetch(`/api/jobs/${job.id}/retry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selected_fields, custom_fields }),
      })
      const data = await readJson(res)
      if (!res.ok) {
        setError(data?.error?.message ?? 'Retry failed')
        setBusy(false)
        return
      }
      setJobId(job.id)
      const next = await poll(job.id)
      if (next && !ACTIVE.has(next.status)) setBusy(false)
    } catch {
      setError('Retry failed')
      setBusy(false)
    }
  }

  async function cancelJob() {
    if (!job || cancelling) return
    setCancelling(true)
    setError(null)
    try {
      const res = await fetch(`/api/jobs/${job.id}/cancel`, { method: 'POST' })
      if (!res.ok) {
        const data = await readJson(res)
        setError(data?.error?.message ?? 'Could not cancel this job')
      } else {
        setNotice('Job canceled.')
      }
      await poll(job.id)
      setBusy(false)
      void loadHistory()
    } catch {
      setError('Could not cancel this job')
    } finally {
      setCancelling(false)
    }
  }

  async function saveCorrections(corrections: Record<string, string>): Promise<boolean> {
    if (!job || Object.keys(corrections).length === 0) return false
    setSaving(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch(`/api/jobs/${job.id}/corrections`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ corrections }),
      })
      const data = await readJson(res)
      if (!res.ok) {
        setError(data?.error?.message ?? 'Could not save corrections')
        return false
      }
      await poll(job.id)
      setNotice(`Saved ${Object.keys(corrections).length} correction${Object.keys(corrections).length === 1 ? '' : 's'}.`)
      return true
    } catch {
      setError('Could not save corrections')
      return false
    } finally {
      setSaving(false)
    }
  }

  function openJob(item: HistoryItem) {
    setError(null)
    setNotice(null)
    clearLocalPreview()
    if (item.id !== jobId) {
      setJob(null)
      setSelected({})
      setCustomInput('')
      setCustomList([])
      setJobId(item.id)
    } else {
      void poll(item.id)
    }
    setBusy(ACTIVE.has(item.status))
  }

  useEffect(() => {
    if (!openJobId) return
    openJob({ id: openJobId, fileName: 'Document', status: 'processing' })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- open once when prop changes
  }, [openJobId])

  async function forgetJob(item: HistoryItem) {
    setError(null)
    try {
      const res = await fetch(`/api/jobs/${item.id}/forget`, { method: 'POST' })
      const data = await readJson(res)
      if (!res.ok) {
        setError(data?.error?.message ?? 'Could not forget document')
        return
      }
      setNotice('Document content removed. Billing records were kept.')
      if (jobId === item.id) resetWork()
      void loadHistory()
    } catch {
      setError('Could not forget document')
    }
  }

  const activeTool = TOOLS.find((t) => t.id === tool) ?? TOOLS[0]
  const failed = !!job && FAILED_STATES.has(job.status)
  const reading =
    !!job && ['queued', 'processing', 'classifying', 'parsing'].includes(job.status)
  const extracting = !!job && ['queued_extract', 'extracting'].includes(job.status)
  const selecting = !!job && job.status === 'awaiting_selection'
  const step = !job ? 1 : job.extracted ? 3 : 2
  const coachPhase = extracting ? 'extracting' : reading || (busy && !selecting) ? 'reading' : 'idle'
  const showProcessCoach =
    reading || extracting || (busy && !selecting && !job?.extracted)

  useEffect(() => {
    if (job?.extracted && ['completed', 'review_required'].includes(job.status)) {
      coach.markSuccess()
      setTadaOpen(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- celebrate once per completed extract
  }, [job?.id, job?.extracted, job?.status])

  useEffect(() => {
    if (!job) return
    if (!(selecting || extracting || job.extracted || reading)) return
    const id = window.requestAnimationFrame(() => {
      sheetRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
    return () => window.cancelAnimationFrame(id)
  }, [job?.id, job?.status, job?.extracted, selecting, extracting, reading])

  const liveMessage = error
    ? `Error: ${error}`
    : job
      ? `${job.file_name}: ${humanize(job.status)}${job.stage ? `, ${humanize(job.stage)}` : ''}${notice ? `. ${notice}` : ''}`
      : busy
        ? 'Uploading document'
        : (notice ?? '')

  const uploadedFiles: UploadFileView[] =
    batchQueue.length > 0
      ? batchQueue.map((item) => ({
          key: item.key,
          fileName: item.fileName,
          status:
            item.status === 'uploading'
              ? 'uploading'
              : item.status === 'queued'
                ? 'ready'
                : item.status === 'error'
                  ? 'error'
                  : 'waiting',
          detail:
            item.status === 'pending'
              ? 'Waiting'
              : item.status === 'uploading'
                ? 'Uploading…'
                : item.status === 'queued'
                  ? item.duplicateOf
                    ? 'Queued · duplicate'
                    : 'Queued'
                  : (item.error ?? 'Failed'),
        }))
      : localPreview
        ? [
            {
              key: localPreview.fileName,
              fileName: localPreview.fileName,
              status: busy && !job ? 'uploading' : job && ACTIVE.has(job.status) ? 'reading' : 'ready',
              detail: busy && !job ? 'Uploading…' : job ? humanize(job.status) : 'Uploaded',
            },
          ]
        : job
          ? [
              {
                key: job.id,
                fileName: job.file_name,
                status: ACTIVE.has(job.status) ? 'reading' : FAILED_STATES.has(job.status) ? 'error' : 'ready',
                detail: humanize(job.status),
              },
            ]
          : []

  const pendingSheet =
    !job && (busy || localPreview || uploadedFiles.length > 0) ? (
      <PendingWorkSheet files={uploadedFiles} localPreview={localPreview} error={error} />
    ) : null

  const sheet = job ? (
    <div ref={sheetRef} className="nx-work-sheet-anchor scroll-mt-24">
      <WorkSheet
        key={job.id}
        job={job}
        files={uploadedFiles}
        localPreview={localPreview}
        selected={selected}
        setSelected={setSelected}
        customInput={customInput}
        setCustomInput={setCustomInput}
        customList={customList}
        addCustom={addCustom}
        removeCustom={removeCustom}
        confirmFields={confirmFields}
        busy={busy}
        cancelling={cancelling}
        onCancel={cancelJob}
        saving={saving}
        onSave={saveCorrections}
        retryJob={retryJob}
        tadaOpen={tadaOpen}
        onDismissTada={() => {
          setTadaOpen(false)
          coach.dismiss(`tada-${job.id}`)
        }}
        showTada={!coach.isDismissed(`tada-${job.id}`)}
        onOpenDocuments={onOpenDocuments}
      />
    </div>
  ) : null

  /* ------------------------------- library view ------------------------------- */

  if (view === 'library') {
    return (
      <div className="space-y-6">
        <LiveRegion>{liveMessage}</LiveRegion>
        <section>
          <p className="nx-type-micro text-gold">Stored results</p>
          <h1 className="mt-2 font-display text-4xl tracking-tight sm:text-5xl">Documents</h1>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-ink-secondary">
            Open any row to review the side-by-side comparator or download Excel, CSV, Word, or JSON.
            Use Forget to soft-delete document content while keeping billing records.
          </p>
          {quota && <QuotaNote quota={quota} />}
        </section>

        <Library
          history={history}
          loaded={historyLoaded}
          error={historyError}
          guest={sessionKey === 'guest' && sessionStatus !== 'loading'}
          search={search}
          setSearch={setSearch}
          statusFilter={statusFilter}
          setStatusFilter={setStatusFilter}
          shelfMode={shelfMode}
          setShelfMode={setShelfMode}
          activeId={jobId}
          onOpen={openJob}
          onForget={forgetJob}
          onRetry={() => {
            setHistoryLoaded(false)
            void loadHistory()
          }}
        />

        {sheet ?? pendingSheet}
        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
      </div>
    )
  }

  /* -------------------------------- studio view ------------------------------- */

  return (
    <div
      className={`nx-studio-board ${
        step === 1 && !failed && !reading && !extracting ? 'is-drop' : ''
      } ${reading || extracting ? 'is-processing' : ''}`}
    >
      <LiveRegion>{liveMessage}</LiveRegion>

      {/* Compact doc-type chips — LMS sliding pill */}
      <div role="group" aria-label="Document type preference" className="nx-chip-track flex justify-center">
        <SlidingChipRow
          activeKey={tool}
          className="flex w-full flex-wrap justify-center gap-1 rounded-2xl border border-line bg-white p-1 shadow-soft sm:justify-start"
          pillClassName="shadow-soft"
        >
          {TOOLS.map((item) => (
            <button
              key={item.id}
              type="button"
              data-chip={item.id}
              aria-pressed={tool === item.id}
              title={item.line}
              onClick={() => setTool(item.id)}
              className={`nx-chip inline-flex items-center gap-1.5 whitespace-nowrap px-2 py-1.5 text-xs sm:px-3 sm:text-sm ${focusRing} ${
                tool === item.id ? 'is-active' : ''
              }`}
            >
              <KpiIcon icon={item.icon} size={28} className="nx-chip-ico" />
              {item.title}
            </button>
          ))}
        </SlidingChipRow>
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
          if (busy) return
          if (step === 1 && !failed && shotRef.current) {
            shotRef.current.shoot(e.dataTransfer.files)
            return
          }
          void onFiles(e.dataTransfer.files, 'upload')
        }}
        className={`nx-drop-shell nx-dropzone nx-studio-drop px-3 py-3 text-center sm:px-5 sm:py-4 md:px-6 ${
          failed
            ? 'ring-2 ring-[var(--nx-danger)]/25'
            : dragOver
              ? 'is-drag'
              : ''
        }`}
      >
        {failed ? (
          <p className="nx-kicker nx-kicker-coral justify-center">
            {job.status === 'failed' ? 'Extraction failed' : 'Job canceled'}
          </p>
        ) : (
          <p className="nx-kicker justify-center">
            Step {step} of 3 · {activeTool.title}
            {reading ? ' · Reading' : extracting ? ' · Extracting' : selecting ? ' · Choose fields' : ''}
          </p>
        )}
        {step !== 1 || failed || reading || extracting ? (
          <div className="nx-studio-hero-ico" aria-hidden>
            <KpiIcon
              icon={failed ? 'eol' : reading || extracting ? 'clock' : step === 2 ? 'assigned' : 'check'}
              size={56}
            />
          </div>
        ) : null}
        <h2 className="mt-1.5 font-display text-xl font-bold tracking-[-0.02em] text-ink sm:text-2xl md:text-3xl">
          {failed
            ? activeTool.title
            : reading
              ? 'Reading your document…'
              : extracting
                ? 'Extracting your fields…'
                : step === 1
                  ? 'Upload files'
                  : selecting
                    ? 'Pick what to keep'
                    : activeTool.title}
        </h2>
        <p className="mx-auto mt-1.5 max-w-lg px-1 text-xs leading-relaxed text-ink-secondary sm:text-sm">
          {failed
            ? (job.error_message ??
              (job.status === 'failed'
                ? 'Something went wrong while reading this document. Try again with another file.'
                : 'This job was canceled. Nothing was extracted.'))
            : reading
              ? 'Nunexa is classifying and parsing the file. Field choices appear when this finishes.'
              : extracting
                ? 'Pulling values for the fields you selected. Hang tight — results are next.'
                : step === 1
                  ? `${activeTool.line}. Load a file, pull back like a slingshot, and release through the hoop.`
                  : selecting
                    ? 'Tick the fields you want. Add a name if something is missing.'
                    : 'Review the document beside the fields, then download Excel, CSV, or Word.'}
        </p>

        {showProcessCoach ? (
          <div className="mt-2.5">
            <DropCoach dragOver={dragOver} busy={busy || reading || extracting} phase={coachPhase} />
          </div>
        ) : null}

        <ol aria-label="Progress" className="nx-stepper mt-3">
          {STEP_LABELS.map((label, i) => {
            const idx = i + 1
            const active = !failed && step === idx
            const done = !failed && step > idx
            return (
              <li
                key={label}
                aria-current={active ? 'step' : undefined}
                data-active={active}
                data-done={done}
                className="nx-step"
              >
                <span className="nx-step-num">{idx}</span>
                {label}
              </li>
            )
          })}
        </ol>

        <div
          className={`nx-drop-stage mx-auto mt-3 w-full max-w-3xl lg:max-w-4xl ${
            failed
              ? 'is-failed'
              : dragOver
                ? 'is-hot'
                : reading || extracting || busy
                  ? 'is-busy'
                  : 'is-idle'
          }`}
        >
          <div className="nx-drop-stage-glow" aria-hidden />
          <div className="nx-drop-stage-grid" aria-hidden />
          {(reading || extracting) && (
            <div className="nx-process-panel" aria-live="polite">
              <div className="nx-process-scan" aria-hidden />
              <p className="nx-process-title">
                {extracting ? 'Extracting selected fields' : 'Parsing document'}
              </p>
              <p className="nx-process-sub">
                {humanize(job?.status ?? 'processing')}
                {job?.stage ? ` · ${humanize(job.stage)}` : ''}
              </p>
              <div className="nx-progress-track" aria-hidden>
                <span />
              </div>
            </div>
          )}
          {!busy && !failed && !reading && !extracting ? (
            <div className="nx-drop-stage-sparkles" aria-hidden>
              {Array.from({ length: 8 }).map((_, i) => (
                <span key={i} style={{ ['--i' as string]: i }} />
              ))}
            </div>
          ) : null}

          <input
            ref={inputRef}
            type="file"
            multiple
            accept="application/pdf,image/png,image/jpeg,image/webp,image/tiff"
            className="hidden"
            tabIndex={-1}
            onChange={(e) => {
              const files = e.target.files
              if (step === 1 && !failed && shotRef.current && files?.length) {
                shotRef.current.shoot(files)
                return
              }
              void onFiles(files, 'upload')
            }}
          />
          <input
            ref={cameraRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            tabIndex={-1}
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null
              if (step === 1 && !failed && shotRef.current && file) {
                shotRef.current.shoot([file])
                return
              }
              void onFile(file, 'camera')
            }}
          />

          {step === 1 && !failed && !reading && !extracting ? (
            <ShotDropCourt
              ref={shotRef}
              active
              hot={dragOver}
              busy={busy}
              uploadedCount={history.length}
              onFiles={(files) => void onFiles(files, tool === 'scan' ? 'camera' : 'upload')}
              onPickFiles={() => {
                if (tool === 'scan') setCameraOpen(true)
                else inputRef.current?.click()
              }}
              onPickCamera={() => setCameraOpen(true)}
              showCamera
            />
          ) : !(reading || extracting) ? (
            <>
              <div className="relative z-[1] flex flex-wrap items-center justify-center gap-3">
                <CoachPulse active={!busy && !failed}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (tool === 'scan') setCameraOpen(true)
                      else inputRef.current?.click()
                    }}
                    className={btnAccent}
                  >
                    {busy && job?.status !== 'awaiting_selection'
                      ? batchQueue.length > 1
                        ? 'Queuing files…'
                        : 'Reading the document…'
                      : failed
                        ? 'Try another file'
                        : tool === 'scan'
                          ? 'Open camera'
                          : 'Choose files'}
                  </button>
                </CoachPulse>
                {tool !== 'scan' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setCameraOpen(true)}
                    className={btnSecondary}
                  >
                    Use camera
                  </button>
                )}
                {failed && (
                  <button type="button" onClick={resetWork} className={btnSecondary}>
                    Start over
                  </button>
                )}
              </div>
              <p className="relative z-[1] mt-2.5 text-xs font-medium text-ink-muted sm:text-xs">
                PDF, PNG, JPG, WEBP, TIFF · drag one or many files onto this sheet
              </p>
            </>
          ) : null}
        </div>

        <CameraCapture
          open={cameraOpen}
          onClose={() => setCameraOpen(false)}
          onCapture={(file) => {
            if (step === 1 && !failed && shotRef.current) {
              shotRef.current.arm([file])
              return
            }
            void onFile(file, 'camera')
          }}
        />

        {batchQueue.length > 1 && (
          <ul
            aria-label="Bulk upload queue"
            className="mx-auto mt-4 grid w-full max-w-3xl gap-1.5 text-left text-xs text-ink-secondary"
          >
            {batchQueue.map((item) => (
              <li
                key={item.key}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-paper px-3 py-2"
              >
                <span className="min-w-0 flex-1 truncate font-medium text-ink">{item.fileName}</span>
                <span className="shrink-0 text-ink-muted">
                  {item.status === 'pending' && 'Waiting'}
                  {item.status === 'uploading' && 'Uploading…'}
                  {item.status === 'queued' && (item.duplicateOf ? 'Queued · duplicate' : 'Queued')}
                  {item.status === 'error' && (item.error ?? 'Failed')}
                </span>
              </li>
            ))}
          </ul>
        )}

        {uploadDuplicateNotice && (
          <p role="status" className="mx-auto mt-3 max-w-3xl text-sm text-[var(--nx-warn)]">
            {uploadDuplicateNotice}
          </p>
        )}

        <div className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
          {quota ? <QuotaNote quota={quota} /> : null}
          {templates.length > 0 ? (
            <label className="inline-flex flex-wrap items-center justify-center gap-2 text-xs text-ink-muted">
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
                className={`${inputClass} !w-auto !py-1.5 text-xs`}
              >
                <option value="">Detect fields for me</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                    {isPublished(t) ? ' (published)' : ''}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>

        {job && !failed && (
          <p className="mt-3 text-xs text-ink-muted">
            {job.file_name} · {humanize(job.status)}
            {job.stage ? ` · ${humanize(job.stage)}` : ''}
            {job.llm_model_used?.startsWith('rules:') ? ' · remembered layout' : ''}
            {job.used_fallback ? ' · fallback model' : ''}
          </p>
        )}
        {error && (
          <p role="alert" className="mt-3 text-sm text-[var(--nx-danger)]">
            {error}
          </p>
        )}
      </section>

      {sheet ?? pendingSheet}

      {history.length > 0 && (
        <section>
          <h3 className="font-display text-2xl tracking-tight">Recent on this account</h3>
          <DocumentShelf history={history.slice(0, 6)} activeId={jobId} onOpen={openJob} mode="cards" />
        </section>
      )}
    </div>
  )
}

/* ---------------------------------- library --------------------------------- */

function Library({
  history,
  loaded,
  error,
  guest,
  search,
  setSearch,
  statusFilter,
  setStatusFilter,
  shelfMode,
  setShelfMode,
  activeId,
  onOpen,
  onForget,
  onRetry,
}: {
  history: HistoryItem[]
  loaded: boolean
  error: string | null
  guest: boolean
  search: string
  setSearch: (v: string) => void
  statusFilter: string
  setStatusFilter: (v: string) => void
  shelfMode: 'cards' | 'table'
  setShelfMode: (v: 'cards' | 'table') => void
  activeId: string | null
  onOpen: (item: HistoryItem) => void
  onForget?: (item: HistoryItem) => void
  onRetry: () => void
}) {
  const statuses = useMemo(() => Array.from(new Set(history.map((h) => h.status))).sort(), [history])
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return history.filter(
      (h) =>
        (statusFilter === 'all' || h.status === statusFilter) &&
        (!q || h.fileName.toLowerCase().includes(q)),
    )
  }, [history, search, statusFilter])

  if (error) {
    return (
      <EmptyState
        title="Could not load documents"
        body={error}
        icon="eol"
        action={
          <button type="button" onClick={onRetry} className={btnPrimary}>
            Try again
          </button>
        }
      />
    )
  }
  if (!loaded) {
    return (
      <p className="rounded-xl border border-line bg-card px-6 py-10 text-center text-sm text-ink-secondary">
        Loading your documents…
      </p>
    )
  }
  if (history.length === 0) {
    return (
      <EmptyState
        title={guest ? 'Sign in to see your documents' : 'Nothing stored yet'}
        body={
          guest
            ? 'Your extracted results are saved to your account. Sign in to browse and download them.'
            : 'Extract a document in the studio and it will appear here.'
        }
        icon="assets"
      />
    )
  }

  const filtersActive = search.trim() !== '' || statusFilter !== 'all'

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-[12rem] flex-1">
          <span className="sr-only">Search by file name</span>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by file name"
            className={inputClass}
          />
        </label>
        <SlidingChipRow
          activeKey={statusFilter}
          scroll
          className="max-w-full rounded-2xl border border-line bg-white p-0.5"
          trackClassName="gap-0.5"
          pillClassName="shadow-soft"
          role="group"
          aria-label="Filter by status"
        >
          {(['all', ...statuses] as string[]).map((s) => (
            <button
              key={s}
              type="button"
              data-chip={s}
              aria-pressed={statusFilter === s}
              onClick={() => setStatusFilter(s)}
              className={`nx-chip relative z-[1] shrink-0 px-3 py-1.5 text-xs font-semibold ${focusRing} ${
                statusFilter === s ? 'is-active' : 'text-ink-muted hover:text-ink'
              }`}
            >
              {s === 'all' ? 'All' : humanize(s)}
            </button>
          ))}
        </SlidingChipRow>
        <SlidingChipRow
          activeKey={shelfMode}
          className="inline-flex rounded-2xl border border-line bg-white p-0.5"
          pillClassName="shadow-soft"
          role="group"
          aria-label="View mode"
        >
          {(['table', 'cards'] as const).map((m) => (
            <button
              key={m}
              type="button"
              data-chip={m}
              aria-pressed={shelfMode === m}
              onClick={() => setShelfMode(m)}
              className={`nx-chip relative z-[1] px-3 py-1.5 text-xs font-semibold capitalize ${focusRing} ${
                shelfMode === m ? 'is-active' : 'text-ink-muted hover:text-ink'
              }`}
            >
              {m}
            </button>
          ))}
        </SlidingChipRow>
      </div>
      <p className="text-xs text-ink-muted" aria-live="polite">
        Showing {filtered.length} of {history.length}
      </p>
      {filtered.length === 0 ? (
        <EmptyState
          title="No matching documents"
          body="Nothing matches your search or status filter."
          icon="assets"
          action={
            filtersActive ? (
              <button
                type="button"
                onClick={() => {
                  setSearch('')
                  setStatusFilter('all')
                }}
                className={btnSecondary}
              >
                Clear filters
              </button>
            ) : undefined
          }
        />
      ) : (
        <DocumentShelf
          history={filtered}
          activeId={activeId}
          onOpen={onOpen}
          onForget={guest ? undefined : onForget}
          mode={shelfMode}
        />
      )}
    </div>
  )
}

/* --------------------------------- work sheet -------------------------------- */

function WorkSheet({
  job,
  files,
  localPreview,
  selected,
  setSelected,
  customInput,
  setCustomInput,
  customList,
  addCustom,
  removeCustom,
  confirmFields,
  retryJob,
  busy,
  cancelling,
  onCancel,
  saving,
  onSave,
  tadaOpen,
  showTada,
  onDismissTada,
  onOpenDocuments,
}: {
  job: JobView
  files: UploadFileView[]
  localPreview?: LocalDocPreview | null
  selected: Record<string, boolean>
  setSelected: Dispatch<SetStateAction<Record<string, boolean>>>
  customInput: string
  setCustomInput: (v: string) => void
  customList: string[]
  addCustom: () => string[]
  removeCustom: (q: string) => void
  confirmFields: () => void
  retryJob: (mode?: 'retry' | 'reextract') => void
  busy: boolean
  cancelling: boolean
  onCancel: () => void
  saving: boolean
  onSave: (corrections: Record<string, string>) => Promise<boolean>
  tadaOpen: boolean
  showTada: boolean
  onDismissTada: () => void
  onOpenDocuments?: () => void
}) {
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [activeField, setActiveField] = useState<string | null>(null)

  const rows = useMemo(
    () => (job.extracted ? Object.entries(job.extracted).filter(([k]) => !k.startsWith('_')) : []),
    [job.extracted],
  )

  const dirty = useMemo(() => {
    const out: Record<string, string> = {}
    for (const [k, v] of rows) {
      if (edits[k] !== undefined && edits[k] !== displayValue(v)) out[k] = edits[k]
    }
    return out
  }, [rows, edits])
  const dirtyCount = Object.keys(dirty).length

  const issues = useMemo(() => collectValidation(job), [job])
  const review = useMemo(() => reviewMeta(job.validation), [job.validation])
  const corrected = isRecord(job.confidence?._corrections) ? job.confidence._corrections : null
  const original = isRecord(job.confidence?._original_extracted) ? job.confidence._original_extracted : null

  const failed = FAILED_STATES.has(job.status)

  const highlightItems = useMemo(() => {
    if (job.extracted) {
      return rows.map(([k, v]) => ({
        key: k,
        label: humanize(k),
        text: edits[k] !== undefined ? edits[k] : displayValue(v),
      }))
    }
    return (job.detected_fields ?? [])
      .filter((f) => selected[f.name] !== false)
      .map((f) => ({
        key: f.name,
        label: humanize(f.name),
        text: f.sample ?? '',
      }))
  }, [job.extracted, job.detected_fields, rows, edits, selected])

  const terms = useMemo(() => buildHighlightTerms(highlightItems), [highlightItems])
  const termIndex = useMemo(() => {
    const map = new Map<string, number>()
    terms.forEach((t, i) => map.set(t.key, i))
    return map
  }, [terms])

  const fieldsPanel = (
    <SectionCard className="nx-compare-pane space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="nx-kicker">Extracted fields</p>
          <h3 className="break-words font-display text-2xl tracking-tight sm:text-3xl">
            {job.status === 'review_required'
              ? 'Review & correct'
              : job.extracted
                ? 'What we took'
                : 'Choose fields'}
          </h3>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <StatusBadge status={job.status} tone={statusTone(job.status)} />
            {job.classification?.doc_type && (
              <span className="rounded-xl border border-line bg-paper px-2 py-0.5 nx-type-micro normal-case tracking-wide text-ink-secondary">
                {humanize(job.classification.doc_type)}
              </span>
            )}
            {job.extracted && (
              <span className="rounded-xl border border-brand-mid/25 bg-nx-primary-soft px-2 py-0.5 nx-type-micro text-brand-mid">
                {rows.length} field{rows.length === 1 ? '' : 's'}
              </span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {job.classification && (
            <p className="text-sm text-ink-secondary">
              {job.classification.source_type ? humanize(job.classification.source_type) : null}
              {job.page_count != null && (
                <>
                  {job.classification.source_type ? ' · ' : ''}
                  {job.page_count} page{job.page_count === 1 ? '' : 's'}
                </>
              )}
            </p>
          )}
          {CANCELABLE.has(job.status) && (
            <button type="button" disabled={cancelling} onClick={onCancel} className={btnDanger}>
              {cancelling ? 'Canceling…' : 'Cancel job'}
            </button>
          )}
        </div>
      </div>

      <StageTimeline status={job.status} stage={job.stage} failed={failed} />

      {ACTIVE.has(job.status) && (
        <div className="nx-progress-track" aria-hidden>
          <span />
        </div>
      )}

      {job.error_message && (
        <p role="alert" className="text-sm text-[var(--nx-danger)]">
          {job.error_message}
        </p>
      )}
      {failed && !job.error_message && (
        <p className="text-sm text-[var(--nx-danger)]">
          {job.status === 'failed' ? 'This job failed.' : 'This job was canceled.'}
        </p>
      )}
      {job.status === 'failed' && (job.can_retry_parse !== false || job.can_reextract) && (
        <button
          type="button"
          disabled={busy}
          onClick={() => retryJob('retry')}
          className={btnSecondary}
        >
          Retry this job
          {typeof job.retry_count === 'number' && job.retry_count > 0 ? ` (${job.retry_count} so far)` : ''}
        </button>
      )}

      {job.business_duplicate && (
        <div
          role="status"
          className="rounded-2xl border border-amber-200 bg-[var(--nx-warn-bg)] px-4 py-3 text-sm text-[var(--nx-warn)]"
        >
          <p className="font-medium">Possible duplicate invoice</p>
          <p className="mt-1 break-words">
            {job.business_duplicate.message}
            {job.business_duplicate.invoice_number
              ? ` Invoice ${job.business_duplicate.invoice_number}.`
              : ''}{' '}
            Prior file: {job.business_duplicate.prior_file_name} (
            {job.business_duplicate.prior_job_id}).
          </p>
        </div>
      )}

      {job.status === 'awaiting_selection' && job.detected_fields && (
        <div className="space-y-4">
          <p className="text-sm text-ink-secondary">
            Tick fields to keep. Matching samples are highlighted in the document text on the right.
          </p>
          <ul className="grid gap-2">
            {job.detected_fields.map((f) => {
              const on = !!selected[f.name]
              const active = activeField === f.name
              const idx = termIndex.get(f.name) ?? 0
              return (
                <li key={f.name}>
                  <label
                    className={`flex cursor-pointer items-start gap-3 rounded-2xl border px-3 py-3 text-sm transition-shadow ${
                      active
                        ? 'border-brand-teal bg-gold-soft shadow-soft'
                        : on
                          ? 'border-line bg-white hover:border-brand-cyan/40'
                          : 'border-dashed border-line bg-paper/70 opacity-80'
                    }`}
                    onMouseEnter={() => setActiveField(f.name)}
                    onFocus={() => setActiveField(f.name)}
                  >
                    <input
                      type="checkbox"
                      className="mt-1 accent-brand-blue"
                      checked={on}
                      onChange={(e) => setSelected((s) => ({ ...s, [f.name]: e.target.checked }))}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2 font-semibold text-ink">
                        <FieldLegendDot index={idx} />
                        {humanize(f.name)}
                        {f.required ? <span className="text-brand-teal"> *</span> : null}
                        <ConfidenceBadge value={f.confidence} />
                      </span>
                      <span className="mt-1 block break-words text-xs text-ink-muted">
                        {f.type ? `${f.type}` : 'field'}
                        {f.sample ? (
                          <>
                            {' · '}
                            <span className="font-medium text-ink-secondary">e.g. {f.sample}</span>
                          </>
                        ) : null}
                      </span>
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>

          <div className="flex flex-wrap gap-2">
            <input
              value={customInput}
              onChange={(e) => setCustomInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addCustom()
                }
              }}
              aria-label="Custom field name"
              placeholder="A field that was not listed"
              className={`${inputClass} min-w-0 flex-1 basis-56`}
            />
            <button type="button" onClick={() => addCustom()} className={btnSecondary}>
              Add field
            </button>
          </div>
          {customList.length > 0 && (
            <ul className="flex flex-wrap gap-2" aria-label="Extra fields to search for">
              {customList.map((q) => (
                <li
                  key={q}
                  className="inline-flex items-center gap-1 rounded-xl border border-line bg-paper py-1 pl-3 pr-1 text-xs text-ink-secondary"
                >
                  {q}
                  <button
                    type="button"
                    onClick={() => removeCustom(q)}
                    aria-label={`Remove ${q}`}
                    className={`rounded-xl px-2 py-0.5 text-ink-muted hover:text-ink ${focusRing}`}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="relative inline-flex flex-col items-start gap-2">
            <CoachPulse active={!busy}>
              <button type="button" disabled={busy} onClick={confirmFields} className={btnPrimary}>
                {busy ? 'Extracting…' : 'Extract selected fields'}
              </button>
            </CoachPulse>
            {!busy ? <FingerPointer label="Tap here when your fields look right" placement="below" /> : null}
          </div>
        </div>
      )}

      {job.extracted && ['completed', 'review_required'].includes(job.status) && (
        <div className="space-y-4">
          {tadaOpen && showTada ? (
            <TadaBanner
              onDownloadHint
              onOpenDocuments={onOpenDocuments}
              onDismiss={onDismissTada}
            />
          ) : null}
          <p className="text-sm text-ink-secondary">
            Click a field to highlight it in the source. Edit a value if Nunexa misread it.
          </p>

          {job.status === 'review_required' && (
            <div
              role="status"
              className="rounded-2xl border border-amber-200 bg-[var(--nx-warn-bg)] px-4 py-3 text-sm text-[var(--nx-warn)]"
            >
              <p className="font-medium">Needs review before you rely on this extract</p>
              {review.missingRequired.length > 0 && (
                <p className="mt-1 break-words">
                  Missing required: {review.missingRequired.map(humanize).join(', ')}. Fix below or re-extract
                  with different fields.
                </p>
              )}
            </div>
          )}

          {issues.length > 0 && (
            <div
              role="group"
              aria-label="Validation issues"
              className="rounded-2xl border border-amber-200 bg-[var(--nx-warn-bg)] px-4 py-3 text-sm text-[var(--nx-warn)]"
            >
              <p className="font-medium">
                {issues.length} thing{issues.length === 1 ? '' : 's'} to double-check
              </p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5">
                {issues.map((it, i) => (
                  <li key={`${it.field ?? 'general'}-${i}`} className="break-words">
                    {it.field ? <span className="font-medium">{humanize(it.field)}: </span> : null}
                    {it.message}
                    {it.severity ? <span className="opacity-70"> ({it.severity})</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {rows.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-line px-4 py-6 text-center text-sm text-ink-secondary">
              No fields were extracted from this document.
            </p>
          ) : (
            <ul className="grid gap-2.5">
              {rows.map(([k, v], i) => {
                const editable = isEditable(v)
                const orig = displayValue(v)
                const isDirty = k in dirty
                const wasCorrected = !!corrected && k in corrected
                const originalSaved = original && k in original ? displayValue(original[k]) : null
                const score = fieldScore(job.confidence, k)
                const inputId = `field-${job.id}-${k}`
                const active = activeField === k
                const idx = termIndex.get(k) ?? i
                return (
                  <li key={k}>
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => setActiveField(k)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          setActiveField(k)
                        }
                      }}
                      className={`rounded-2xl border px-3.5 py-3 text-left transition-shadow ${
                        active
                          ? 'border-brand-teal bg-gold-soft shadow-lift'
                          : 'border-line bg-white hover:border-brand-cyan/35 hover:shadow-soft'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label
                          htmlFor={inputId}
                          className="flex items-center gap-2 nx-type-micro text-ink-muted"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <FieldLegendDot index={idx} />
                          {humanize(k)}
                        </label>
                        <div className="flex items-center gap-1.5">
                          <ConfidenceBadge value={score} />
                          {isDirty && (
                            <span className="rounded-full bg-[var(--nx-warn-bg)] px-2 py-0.5 text-xs font-medium text-[var(--nx-warn)]">
                              edited
                            </span>
                          )}
                          {!isDirty && wasCorrected && (
                            <span className="rounded-full bg-pine-soft px-2 py-0.5 text-xs font-medium text-pine">
                              corrected
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="mt-2 min-w-0" onClick={(e) => e.stopPropagation()}>
                        {editable ? (
                          <input
                            id={inputId}
                            value={edits[k] ?? orig}
                            onFocus={() => setActiveField(k)}
                            onChange={(e) => setEdits((s) => ({ ...s, [k]: e.target.value }))}
                            placeholder="—"
                            className={`w-full rounded-xl border bg-paper px-3 py-2 text-base font-semibold tracking-tight text-ink ${
                              isDirty
                                ? 'border-amber-400 bg-[var(--nx-warn-bg)]'
                                : 'border-transparent hover:border-line'
                            } ${focusRing}`}
                          />
                        ) : (
                          <code
                            id={inputId}
                            className="block w-full break-words rounded-xl bg-paper px-3 py-2 text-sm font-medium"
                          >
                            {orig || '—'}
                          </code>
                        )}
                      </div>
                      {isDirty && (
                        <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                          <span className="break-words">Was: {orig === '' ? '—' : orig}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setEdits((s) => {
                                const next = { ...s }
                                delete next[k]
                                return next
                              })
                            }
                            className={`rounded text-brand-teal underline ${focusRing}`}
                          >
                            Revert
                          </button>
                        </p>
                      )}
                      {!isDirty && wasCorrected && originalSaved !== null && originalSaved !== orig && (
                        <p className="mt-2 break-words text-xs text-ink-muted">
                          Originally read as: {originalSaved === '' ? '—' : originalSaved}
                        </p>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}

          {dirtyCount > 0 && (
            <div className="sticky bottom-3 z-10 flex flex-wrap items-center gap-3 rounded-2xl border border-amber-200 bg-[var(--nx-warn-bg)]/95 px-4 py-3 backdrop-blur-sm">
              <p className="text-sm text-[var(--nx-warn)]">
                {dirtyCount} unsaved edit{dirtyCount === 1 ? '' : 's'}. Save before downloading so exports match.
              </p>
              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  const ok = await onSave(dirty)
                  if (ok) setEdits({})
                }}
                className={btnPrimary}
              >
                {saving ? 'Saving…' : 'Save corrections'}
              </button>
              <button type="button" disabled={saving} onClick={() => setEdits({})} className={btnSecondary}>
                Discard
              </button>
            </div>
          )}

          {job.custom_field_attempts && job.custom_field_attempts.length > 0 && (
            <p className="text-xs text-ink-muted">
              Extra fields:{' '}
              {job.custom_field_attempts.map((a) => `${a.query} ${a.found ? 'found' : 'not found'}`).join(' · ')}
            </p>
          )}

          <div className="flex flex-wrap gap-2 border-t border-line pt-4">
            {job.can_reextract !== false && (
              <button
                type="button"
                disabled={busy || saving}
                onClick={() => retryJob('reextract')}
                className={btnSecondary}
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
              <a key={fmt} className={btnPrimary} href={`/api/jobs/${job.id}/export?format=${fmt}`}>
                {label}
              </a>
            ))}
          </div>
          {job.can_reextract !== false && job.detected_fields && (
            <div className="space-y-3 rounded-2xl border border-line bg-paper p-4">
              <p className="text-sm text-ink-secondary">
                Original is kept for a while — change the checklist and re-extract without uploading again.
              </p>
              <ul className="grid gap-2 sm:grid-cols-2">
                {job.detected_fields.map((f) => (
                  <li key={f.name}>
                    <label className="flex items-start gap-2 text-sm text-ink">
                      <input
                        type="checkbox"
                        className="mt-1 accent-brand-blue"
                        checked={!!selected[f.name]}
                        onChange={(e) => setSelected((s) => ({ ...s, [f.name]: e.target.checked }))}
                      />
                      <span>{humanize(f.name)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {!job.extracted && job.status !== 'awaiting_selection' && !failed && ACTIVE.has(job.status) && (
        <div className="nx-process-panel is-side" role="status">
          <div className="nx-process-scan" aria-hidden />
          <p className="nx-process-title">
            {['queued_extract', 'extracting'].includes(job.status)
              ? 'Extracting selected fields…'
              : 'Reading the document…'}
          </p>
          <p className="nx-process-sub">
            {humanize(job.status)}
            {job.stage ? ` · ${humanize(job.stage)}` : ''}
          </p>
          <div className="nx-progress-track" aria-hidden>
            <span />
          </div>
        </div>
      )}
    </SectionCard>
  )

  return (
    <ComparatorShell
      left={fieldsPanel}
      right={
        <div className="space-y-3">
          <UploadedFilesRail files={files} uploading={busy && ACTIVE.has(job.status)} />
          <DocumentSourcePane
            jobId={job.id}
            fileName={job.file_name}
            mimeType={job.mime_type}
            previewMarkdown={job.preview_markdown}
            localPreview={localPreview}
            terms={terms}
            activeKey={activeField}
            onSelectField={setActiveField}
          />
        </div>
      }
    />
  )
}

function PendingWorkSheet({
  files,
  localPreview,
  error,
}: {
  files: UploadFileView[]
  localPreview: LocalDocPreview | null
  error: string | null
}) {
  const file = files[0]
  const previewName = localPreview?.fileName || file?.fileName || 'Document'
  const previewUrl = localPreview?.url
  const mime = localPreview?.mimeType || ''
  const showPdf = Boolean(previewUrl) && (mime.includes('pdf') || previewName.toLowerCase().endsWith('.pdf'))
  const showImg =
    Boolean(previewUrl) &&
    (mime.startsWith('image/') || /\.(png|jpe?g|webp|gif|tiff?)$/i.test(previewName))

  return (
    <ComparatorShell
      left={
        <SectionCard className="nx-compare-pane nx-extract-wait space-y-4">
          <p className="nx-kicker">Extract</p>
          <h3 className="font-display text-2xl tracking-tight sm:text-3xl">Preparing fields</h3>
          <p className="text-sm leading-relaxed text-ink-secondary">
            Your files landed on the right. Nunexa is uploading them, then the extracted fields will
            appear here.
          </p>
          <div className="nx-extract-scan" aria-hidden>
            <span />
          </div>
          <div className="nx-progress-track" aria-hidden>
            <span />
          </div>
          {error ? (
            <p role="alert" className="text-sm text-[var(--nx-danger)]">
              {error}
            </p>
          ) : (
            <p className="text-xs text-ink-muted">Keep this tab open while the upload finishes.</p>
          )}
        </SectionCard>
      }
      right={
        <div className="space-y-3">
          <UploadedFilesRail files={files} uploading />
          <aside className="nx-compare-pane nx-upload-preview flex min-h-[22rem] flex-col overflow-hidden rounded-2xl border border-line bg-white shadow-soft">
            <div className="flex items-center justify-between gap-2 border-b border-line bg-paper/80 px-3 py-2.5 sm:px-4">
              <div className="min-w-0">
                <p className="nx-kicker">Uploaded files</p>
                <p className="truncate text-sm font-semibold text-ink">{previewName}</p>
              </div>
              <span className="nx-upload-pulse">Uploading</span>
            </div>
            <div className="flex flex-1 items-center justify-center bg-paper/70 p-3 sm:p-4">
              {showPdf && previewUrl ? (
                <iframe
                  title={`Preview of ${previewName}`}
                  src={previewUrl}
                  className="h-[min(70vh,40rem)] w-full rounded-xl border border-line bg-white"
                />
              ) : showImg && previewUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={previewUrl}
                  alt={`Preview of ${previewName}`}
                  className="mx-auto max-h-[min(70vh,40rem)] w-auto max-w-full rounded-xl border border-line object-contain shadow-soft"
                />
              ) : (
                <p className="text-sm text-ink-muted">File preview will appear here.</p>
              )}
            </div>
          </aside>
        </div>
      }
    />
  )
}

function UploadedFilesRail({
  files,
  uploading,
}: {
  files: UploadFileView[]
  uploading?: boolean
}) {
  if (files.length === 0) return null
  return (
    <section
      aria-label="Uploaded files"
      className={`nx-file-rail rounded-2xl border border-line bg-white p-3 shadow-soft ${uploading ? 'is-uploading' : ''}`}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="nx-kicker">Uploaded files</p>
        <span className="text-xs font-semibold text-ink-muted">{files.length}</span>
      </div>
      <ul className="grid gap-1.5">
        {files.map((file, i) => (
          <li
            key={file.key}
            className="nx-file-rail-item flex items-center justify-between gap-2 rounded-xl border border-line bg-paper px-3 py-2 text-left text-xs"
            style={{ ['--i' as string]: i }}
          >
            <span className="min-w-0 truncate font-medium text-ink">{file.fileName}</span>
            <span
              className={`shrink-0 font-semibold ${
                file.status === 'error'
                  ? 'text-[var(--nx-danger)]'
                  : file.status === 'uploading' || file.status === 'reading'
                    ? 'text-brand-teal'
                    : 'text-ink-muted'
              }`}
            >
              {file.detail}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/* ---------------------------------- shelf ---------------------------------- */

function DocumentShelf({
  history,
  activeId,
  onOpen,
  onForget,
  mode = 'cards',
}: {
  history: HistoryItem[]
  activeId?: string | null
  onOpen: (item: HistoryItem) => void
  onForget?: (item: HistoryItem) => void
  mode?: 'cards' | 'table'
}) {
  const [forgetTarget, setForgetTarget] = useState<HistoryItem | null>(null)
  const [forgetting, setForgetting] = useState(false)

  if (history.length === 0) {
    return (
      <EmptyState
        title="Nothing stored yet"
        body="Extract a document in the studio and it will appear here."
        icon="assets"
      />
    )
  }

  const forgetDialog = (
    <ConfirmDialog
      open={Boolean(forgetTarget)}
      title="Forget this document?"
      body="Removes stored content and extracted payload. Billing and audit shells are kept. This cannot be undone."
      confirmLabel="Forget"
      danger
      busy={forgetting}
      onCancel={() => setForgetTarget(null)}
      onConfirm={() => {
        if (!forgetTarget || !onForget) return
        setForgetting(true)
        void Promise.resolve(onForget(forgetTarget)).finally(() => {
          setForgetting(false)
          setForgetTarget(null)
        })
      }}
    />
  )

  if (mode === 'table') {
    return (
      <>
      <div className="mt-2 overflow-x-auto rounded-xl border border-line bg-card shadow-soft">
        <table className="w-full min-w-[36rem] border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-line nx-type-micro text-ink-muted">
              <th className="px-4 py-3 font-medium">File</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3 font-medium">Pages</th>
              <th className="px-4 py-3 font-medium">Created</th>
              <th className="px-4 py-3 font-medium">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {history.map((item) => (
              <tr
                key={item.id}
                className={`border-b border-line last:border-0 ${
                  activeId === item.id ? 'bg-gold-soft/25' : 'hover:bg-paper/80'
                }`}
              >
                <td className="max-w-[16rem] truncate px-4 py-3 font-medium sm:max-w-xs">{item.fileName}</td>
                <td className="px-4 py-3">
                  <StatusBadge status={item.status} tone={statusTone(item.status)} />
                </td>
                <td className="px-4 py-3 text-ink-secondary">
                  {item.pageCount != null ? item.pageCount : '—'}
                </td>
                <td className="whitespace-nowrap px-4 py-3 text-ink-secondary">
                  {item.createdAt ? new Date(item.createdAt).toLocaleDateString() : '—'}
                </td>
                <td className="px-4 py-3 text-right">
                  <button
                    type="button"
                    onClick={() => onOpen(item)}
                    aria-current={activeId === item.id ? 'true' : undefined}
                    className={`${btnGhost} nx-btn-sm text-brand-teal`}
                  >
                    Open
                  </button>
                  {onForget && (
                    <button
                      type="button"
                      onClick={() => setForgetTarget(item)}
                      className={`${btnGhost} nx-btn-sm text-[var(--nx-danger)]`}
                    >
                      Forget
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {forgetDialog}
      </>
    )
  }

  return (
    <>
    <ul className="mt-4 grid gap-3 sm:grid-cols-2">
      {history.map((item) => (
        <li key={item.id} className="min-w-0">
          <div
            className={`rounded-xl border bg-card px-5 py-4 ${
              activeId === item.id ? 'border-gold' : 'border-line'
            }`}
          >
            <button
              type="button"
              onClick={() => onOpen(item)}
              aria-current={activeId === item.id ? 'true' : undefined}
              className={`flex w-full items-start justify-between gap-3 text-left hover:opacity-90 ${focusRing}`}
            >
              <span className="min-w-0">
                <span className="block break-words font-medium">{item.fileName}</span>
                <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                  <StatusBadge status={item.status} tone={statusTone(item.status)} />
                  <span>
                    {item.pageCount != null ? `${item.pageCount} page${item.pageCount === 1 ? '' : 's'}` : ''}
                    {item.pageCount != null && item.createdAt ? ' · ' : ''}
                    {item.createdAt ? new Date(item.createdAt).toLocaleDateString() : ''}
                  </span>
                </span>
              </span>
              <span className="shrink-0 nx-type-micro text-gold">Open</span>
            </button>
            {onForget && (
              <button
                type="button"
                onClick={() => setForgetTarget(item)}
                className={`mt-2 text-xs text-[var(--nx-danger)] underline ${focusRing}`}
              >
                Forget document
              </button>
            )}
          </div>
        </li>
      ))}
    </ul>
    {forgetDialog}
    </>
  )
}

/* ---------------------------------- bits ----------------------------------- */

function QuotaNote({ quota }: { quota: Quota }) {
  return (
    <p className="text-xs text-ink-muted">
      {quota.mode === 'paid_pages'
        ? `${quota.plan_code}: ${quota.pages_remaining ?? 0} pages left${
            (quota.pack_pages_remaining ?? 0) > 0
              ? ` (${quota.subscription_pages_remaining ?? 0} monthly + ${quota.pack_pages_remaining} pack)`
              : ''
          }${quota.subscription_status === 'expired' ? ' · subscription expired' : ''}${
            quota.subscription_status === 'past_due' ? ' · payment past due' : ''
          }`
        : `Free extracts used ${quota.free_used} of ${quota.free_limit}${
            (quota.free_reserved ?? 0) > 0 ? ` (${quota.free_reserved} in progress)` : ''
          }`}
      {quota.checkout_required ? ' · open Business to add pages' : ''}
    </p>
  )
}

/** Renders only for numeric scores; ignores meta values like `_meta` / `_validation`. */
function ConfidenceBadge({ value }: { value: unknown }) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const ratio = value > 1 ? value / 100 : value
  const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)))
  const low = ratio < 0.7
  return (
    <span
      className={`ml-2 inline-block rounded-xl px-2 py-0.5 text-xs font-medium ${
        low ? 'bg-coral-soft text-brand-orange' : 'bg-gold-soft text-brand-blue'
      }`}
      title={low ? 'Low confidence — worth checking' : 'Confidence'}
    >
      {pct}%
      <span className="sr-only">{low ? ' confidence, low' : ' confidence'}</span>
    </span>
  )
}
