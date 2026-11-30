'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

type JobView = {
  id: string
  status: string
  stage: string | null
  file_name: string
  page_count: number | null
  classification: {
    source_type?: string
    doc_type?: string
    ocr_page_count?: number
    pages?: Array<{
      page_number: number
      needs_ocr: boolean
      reasons: string[]
      pipeline_tier: string
    }>
  } | null
  preview_markdown: string | null
  ocr_engine: string | null
  error_message: string | null
  total_processing_ms: number | null
}

export function ExtractPanel() {
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [jobId, setJobId] = useState<string | null>(null)
  const [job, setJob] = useState<JobView | null>(null)

  const poll = useCallback(async (id: string) => {
    const res = await fetch(`/api/jobs/${id}`)
    const data = await res.json()
    if (!res.ok) {
      setError(data?.error?.message ?? 'Failed to load job')
      return null
    }
    setJob(data)
    return data as JobView
  }, [])

  useEffect(() => {
    if (!jobId) return
    let cancelled = false
    const tick = async () => {
      const data = await poll(jobId)
      if (cancelled || !data) return
      if (data.status === 'queued' || data.status === 'processing' || data.status === 'classifying' || data.status === 'parsing') {
        window.setTimeout(tick, 1500)
      } else {
        setBusy(false)
      }
    }
    tick()
    return () => {
      cancelled = true
    }
  }, [jobId, poll])

  async function onFile(file: File | null) {
    if (!file) return
    setError(null)
    setBusy(true)
    setJob(null)
    setJobId(null)
    try {
      const body = new FormData()
      body.append('file', file)
      const res = await fetch('/api/jobs', { method: 'POST', body })
      const data = await res.json()
      if (!res.ok) {
        setError(data?.error?.message ?? 'Upload failed')
        setBusy(false)
        return
      }
      setJobId(data.job_id)
    } catch {
      setError('Upload failed')
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-zinc-200 bg-white p-6">
        <h2 className="text-lg font-medium">Extract</h2>
        <p className="mt-1 text-sm text-zinc-600">
          Upload a PDF or image. Nunexa classifies pages, extracts text (OCR if needed), and shows a preview.
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-3">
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
            {busy ? 'Processing…' : 'Upload / camera'}
          </button>
          {job && (
            <span className="text-xs text-zinc-500">
              {job.status}
              {job.stage ? ` · ${job.stage}` : ''}
              {job.total_processing_ms != null ? ` · ${job.total_processing_ms}ms` : ''}
            </span>
          )}
        </div>
        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
      </div>

      {job && (
        <div className="rounded-xl border border-zinc-200 bg-white p-6">
          <h3 className="font-medium">{job.file_name}</h3>
          {job.error_message && (
            <p className="mt-2 text-sm text-red-600">{job.error_message}</p>
          )}

          {job.classification && (
            <div className="mt-3 space-y-2 text-sm">
              <p className="text-zinc-600">
                Source: <code className="rounded bg-zinc-100 px-1">{job.classification.source_type}</code>
                {job.page_count != null && <> · {job.page_count} page(s)</>}
                {job.classification.ocr_page_count != null && (
                  <> · OCR pages: {job.classification.ocr_page_count}</>
                )}
                {job.ocr_engine && <> · engine: {job.ocr_engine}</>}
              </p>
              {job.classification.pages && job.classification.pages.length > 0 && (
                <ul className="space-y-1 text-xs text-zinc-500">
                  {job.classification.pages.map((p) => (
                    <li key={p.page_number}>
                      Page {p.page_number}: {p.pipeline_tier}
                      {p.needs_ocr ? ` · needs_ocr (${p.reasons.join(', ') || 'yes'})` : ' · digital text'}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {job.preview_markdown && (
            <div className="mt-4">
              <h4 className="text-sm font-medium text-zinc-800">Preview</h4>
              <pre className="mt-2 max-h-96 overflow-auto rounded-lg border border-zinc-100 bg-zinc-50 p-3 text-xs whitespace-pre-wrap text-zinc-800">
                {job.preview_markdown}
              </pre>
            </div>
          )}

          {(job.status === 'queued' || job.status === 'processing' || job.status === 'classifying' || job.status === 'parsing') && (
            <p className="mt-3 text-xs text-amber-700">Working — classify → parse (no AI in P1)</p>
          )}
        </div>
      )}
    </div>
  )
}
