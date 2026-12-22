'use client'

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { SlidingChipRow } from './sliding-chip-row'
import { focusRing } from './ui'

export type LocalDocPreview = {
  url: string
  mimeType: string
  fileName: string
}

export type HighlightTerm = {
  key: string
  label: string
  text: string
  colorIndex: number
}

const HL_COLORS = [
  { bg: 'rgba(24, 119, 242, 0.2)', ring: '#1877f2' },
  { bg: 'rgba(0, 184, 217, 0.2)', ring: '#00b8d9' },
  { bg: 'rgba(0, 167, 111, 0.2)', ring: '#00a76f' },
  { bg: 'rgba(255, 171, 0, 0.22)', ring: '#ffab00' },
  { bg: 'rgba(255, 86, 48, 0.2)', ring: '#ff5630' },
  { bg: 'rgba(201, 60, 55, 0.22)', ring: '#c93c37' },
]

function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Build stable highlight terms from field samples/values (min length 2). */
export function buildHighlightTerms(
  items: Array<{ key: string; label: string; text: string | null | undefined }>,
): HighlightTerm[] {
  const out: HighlightTerm[] = []
  const seen = new Set<string>()
  items.forEach((item, i) => {
    const text = (item.text ?? '').trim()
    if (text.length < 2) return
    const norm = text.toLowerCase()
    if (seen.has(norm)) return
    seen.add(norm)
    out.push({
      key: item.key,
      label: item.label,
      text,
      colorIndex: i % HL_COLORS.length,
    })
  })
  return out
}

function renderHighlightedText(source: string, terms: HighlightTerm[], activeKey: string | null) {
  if (!source) return null
  if (terms.length === 0) {
    return <span className="whitespace-pre-wrap break-words">{source}</span>
  }

  const sorted = [...terms].sort((a, b) => b.text.length - a.text.length)
  const pattern = new RegExp(`(${sorted.map((t) => escapeRegExp(t.text)).join('|')})`, 'gi')
  const parts = source.split(pattern)

  return (
    <span className="whitespace-pre-wrap break-words">
      {parts.map((part, i) => {
        if (!part) return null
        const match = sorted.find((t) => t.text.toLowerCase() === part.toLowerCase())
        if (!match) return <span key={`t-${i}`}>{part}</span>
        const color = HL_COLORS[match.colorIndex]
        const active = activeKey === match.key
        return (
          <mark
            key={`h-${i}-${match.key}`}
            data-field={match.key}
            title={match.label}
            className="rounded-[0.2em] px-0.5 transition-[box-shadow,background-color] duration-300"
            style={{
              backgroundColor: color.bg,
              boxShadow: active ? `0 0 0 2px ${color.ring}` : undefined,
              fontWeight: active ? 700 : 500,
            }}
          >
            {part}
          </mark>
        )
      })}
    </span>
  )
}

function isPdf(mime: string, name: string) {
  return mime.includes('pdf') || name.toLowerCase().endsWith('.pdf')
}

function isImage(mime: string, name: string) {
  if (mime.startsWith('image/')) return true
  return /\.(png|jpe?g|webp|gif|tiff?)$/i.test(name)
}

/**
 * Source pane for the comparator: live file preview + OCR text with field highlights.
 * The studio places this pane on the right after upload.
 */
export function DocumentSourcePane({
  jobId,
  fileName,
  mimeType,
  previewMarkdown,
  localPreview,
  terms,
  activeKey,
  onSelectField,
}: {
  jobId: string
  fileName: string
  mimeType?: string | null
  previewMarkdown: string | null
  localPreview?: LocalDocPreview | null
  terms: HighlightTerm[]
  activeKey: string | null
  onSelectField?: (key: string) => void
}) {
  const textRef = useRef<HTMLDivElement>(null)
  const [tab, setTab] = useState<'document' | 'text'>('document')
  const [remoteUrl, setRemoteUrl] = useState<string | null>(null)
  const [remoteMime, setRemoteMime] = useState<string | null>(null)
  const [fileGone, setFileGone] = useState(false)
  const [loadingFile, setLoadingFile] = useState(false)

  const previewUrl = localPreview?.url || remoteUrl
  const previewMime = localPreview?.mimeType || remoteMime || mimeType || ''
  const previewName = localPreview?.fileName || fileName
  const canShowDoc = Boolean(previewUrl) && !fileGone
  const hasText = Boolean(previewMarkdown?.trim())

  useEffect(() => {
    if (localPreview?.url) {
      setFileGone(false)
      setRemoteUrl(null)
      return
    }
    let revoked: string | null = null
    let cancelled = false
    setLoadingFile(true)
    setFileGone(false)
    ;(async () => {
      try {
        const res = await fetch(`/api/jobs/${jobId}/file`)
        if (cancelled) return
        if (res.status === 410 || res.status === 404) {
          setFileGone(true)
          setRemoteUrl(null)
          setTab((t) => (hasText ? 'text' : t))
          return
        }
        if (!res.ok) {
          setFileGone(true)
          return
        }
        const blob = await res.blob()
        if (cancelled) return
        const url = URL.createObjectURL(blob)
        revoked = url
        setRemoteUrl(url)
        setRemoteMime(blob.type || mimeType || '')
        setFileGone(false)
      } catch {
        if (!cancelled) setFileGone(true)
      } finally {
        if (!cancelled) setLoadingFile(false)
      }
    })()
    return () => {
      cancelled = true
      if (revoked) URL.revokeObjectURL(revoked)
    }
  }, [jobId, localPreview?.url, mimeType, hasText])

  useEffect(() => {
    if (!canShowDoc && hasText) setTab('text')
    else if (canShowDoc) setTab('document')
  }, [canShowDoc, hasText])

  useEffect(() => {
    if (!activeKey || !textRef.current) return
    const el = textRef.current.querySelector(`[data-field="${CSS.escape(activeKey)}"]`)
    if (el) {
      if (tab !== 'text' && hasText) setTab('text')
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [activeKey, tab, hasText])

  const showPdf = previewUrl && isPdf(previewMime, previewName)
  const showImg = previewUrl && isImage(previewMime, previewName)

  return (
    <aside className="nx-compare-pane flex min-h-0 flex-col overflow-hidden rounded-2xl border border-line bg-white shadow-soft">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-paper/80 px-3 py-2.5 sm:px-4">
        <div className="min-w-0">
          <p className="nx-kicker">Source</p>
          <p className="truncate text-sm font-semibold text-ink">{fileName}</p>
        </div>
        <SlidingChipRow
          activeKey={tab}
          className="inline-flex rounded-2xl border border-line bg-white p-0.5 text-xs font-semibold"
          pillClassName="shadow-soft"
          role="group"
          aria-label="Source view"
        >
          <button
            type="button"
            data-chip="document"
            aria-pressed={tab === 'document'}
            disabled={!canShowDoc && !loadingFile}
            onClick={() => setTab('document')}
            className={`nx-chip relative z-[1] px-3 py-1.5 ${focusRing} ${
              tab === 'document' ? 'is-active' : 'text-ink-muted hover:text-ink'
            } disabled:opacity-40`}
          >
            Document
          </button>
          <button
            type="button"
            data-chip="text"
            aria-pressed={tab === 'text'}
            disabled={!hasText}
            onClick={() => setTab('text')}
            className={`nx-chip relative z-[1] px-3 py-1.5 ${focusRing} ${
              tab === 'text' ? 'is-active' : 'text-ink-muted hover:text-ink'
            } disabled:opacity-40`}
          >
            Highlights
          </button>
        </SlidingChipRow>
      </div>

      {terms.length > 0 && (
        <div className="flex flex-wrap gap-1.5 border-b border-line px-3 py-2 sm:px-4">
          {terms.map((t) => {
            const color = HL_COLORS[t.colorIndex]
            const active = activeKey === t.key
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => {
                  onSelectField?.(t.key)
                  setTab('text')
                }}
                className="inline-flex max-w-full items-center gap-1.5 truncate rounded-full border px-2.5 py-1 text-xs font-semibold transition-shadow"
                style={{
                  backgroundColor: color.bg,
                  borderColor: active ? color.ring : 'transparent',
                  boxShadow: active ? `0 0 0 1px ${color.ring}` : undefined,
                }}
                title={t.text}
              >
                <span className="truncate">{t.label}</span>
              </button>
            )
          })}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto bg-paper/70">
        {tab === 'document' ? (
          <div className="flex h-full min-h-[22rem] flex-col p-3 sm:p-4">
            {loadingFile && !previewUrl ? (
              <div className="flex flex-1 items-center justify-center text-sm text-ink-muted">
                Loading document…
              </div>
            ) : showPdf && previewUrl ? (
              <iframe
                title={`Preview of ${previewName}`}
                src={previewUrl}
                className="h-[min(70vh,40rem)] w-full flex-1 rounded-xl border border-line bg-white"
              />
            ) : showImg && previewUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewUrl}
                alt={`Preview of ${previewName}`}
                className="mx-auto max-h-[min(70vh,40rem)] w-auto max-w-full rounded-xl border border-line object-contain shadow-soft"
              />
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line bg-white px-4 py-10 text-center">
                <p className="text-sm font-medium text-ink">
                  {fileGone ? 'Original file was removed after extraction' : 'Preview unavailable'}
                </p>
                <p className="max-w-sm text-xs text-ink-muted">
                  {hasText
                    ? 'Open the Highlights tab to see the text Nunexa read, with extracted values marked.'
                    : 'Document preview will appear here after upload.'}
                </p>
                {hasText && (
                  <button
                    type="button"
                    onClick={() => setTab('text')}
                    className="mt-2 rounded-full bg-nx-primary px-4 py-2 text-xs font-semibold text-white shadow-lift"
                  >
                    Show highlights
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          <div ref={textRef} className="space-y-3 p-3 sm:p-4">
            <p className="text-xs text-ink-muted">
              Values taken from the document are highlighted. Click a field on the left to jump here.
            </p>
            <div
              className="rounded-xl border border-line bg-white p-4 text-[13px] leading-relaxed text-ink-secondary shadow-soft"
              onClick={(e) => {
                const mark = (e.target as HTMLElement).closest('mark[data-field]')
                if (mark) onSelectField?.(mark.getAttribute('data-field') || '')
              }}
            >
              {hasText
                ? renderHighlightedText(previewMarkdown || '', terms, activeKey)
                : 'No readable text yet — waiting for classification.'}
            </div>
          </div>
        )}
      </div>
    </aside>
  )
}

export function ComparatorShell({
  left,
  right,
}: {
  left: ReactNode
  right: ReactNode
}) {
  return (
    <div className="nx-compare nx-compare-split grid min-h-[28rem] gap-3 lg:grid-cols-2 lg:gap-4 xl:gap-5">
      <div className="min-w-0">{left}</div>
      <div className="min-w-0 lg:sticky lg:top-[4.25rem] lg:max-h-[calc(100vh-5.5rem)] lg:self-start">
        {right}
      </div>
    </div>
  )
}

export function FieldLegendDot({ index }: { index: number }) {
  const color = HL_COLORS[index % HL_COLORS.length]
  return (
    <span
      className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
      style={{ backgroundColor: color.ring }}
      aria-hidden
    />
  )
}
