'use client'

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { KpiIcon, KpiWatermark, type KpiIconKey } from './kpi-icons'

/** Shared focus-visible ring for interactive controls (WCAG-friendly). */
export const focusRing =
  'outline-none focus-visible:ring-2 focus-visible:ring-brand-blue/40 focus-visible:ring-offset-2 focus-visible:ring-offset-paper'

/** Default (md) buttons — blue→teal gradient for primary/accent. */
export const btnPrimary = `nx-btn nx-btn-primary`
export const btnAccent = `nx-btn nx-btn-accent`
export const btnSecondary = `nx-btn nx-btn-secondary`
export const btnDanger = `nx-btn nx-btn-danger`
export const btnGhost = `nx-btn nx-btn-ghost`

/** Compact toolbar / header controls */
export const btnPrimarySm = `nx-btn nx-btn-sm nx-btn-primary`
export const btnSecondarySm = `nx-btn nx-btn-sm nx-btn-secondary`
export const btnGhostSm = `nx-btn nx-btn-sm nx-btn-ghost`

/** Hero / empty-state CTAs */
export const btnPrimaryLg = `nx-btn nx-btn-lg nx-btn-primary`
export const btnSecondaryLg = `nx-btn nx-btn-lg nx-btn-secondary`

export const inputClass = `nx-input`

export function StatusBadge({
  status,
  tone = 'neutral',
}: {
  status: string
  tone?: 'neutral' | 'ok' | 'warn' | 'error'
}) {
  const tones = {
    neutral: 'bg-mist text-ink-secondary border-transparent',
    ok: 'bg-pine-soft text-pine-mid border-transparent',
    warn: 'bg-[var(--nx-warn-bg)] text-[var(--nx-warn)] border-transparent',
    error: 'bg-coral-soft text-coral border-transparent',
  }
  return (
    <span
      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-bold capitalize tracking-normal ${tones[tone]}`}
    >
      {status.replaceAll('_', ' ')}
    </span>
  )
}

export function EmptyState({
  title,
  body,
  action,
  icon = 'assets',
}: {
  title: string
  body: string
  action?: ReactNode
  icon?: KpiIconKey
}) {
  return (
    <div className="rounded-2xl border border-dashed border-line bg-card px-6 py-10 text-center shadow-soft">
      <div className="nx-empty-ico mx-auto mb-3" aria-hidden>
        <KpiIcon icon={icon} size={80} />
      </div>
      <h3 className="nx-type-title text-[1.5rem]">{title}</h3>
      <p className="mx-auto mt-2 max-w-md text-sm text-ink-secondary">{body}</p>
      {action ? <div className="mt-5 flex justify-center">{action}</div> : null}
    </div>
  )
}

export function SectionCard({
  eyebrow,
  title,
  children,
  className = '',
}: {
  eyebrow?: string
  title?: string
  children: ReactNode
  className?: string
}) {
  return (
    <section className={`nx-panel p-6 ${className}`}>
      {eyebrow && <p className="nx-kicker">{eyebrow}</p>}
      {title && <h2 className="nx-type-title mt-1 text-ink">{title}</h2>}
      <div className={title || eyebrow ? 'mt-4' : ''}>{children}</div>
    </section>
  )
}

export function LiveRegion({ children }: { children: ReactNode }) {
  return (
    <div role="status" aria-live="polite" className="sr-only">
      {children}
    </div>
  )
}

export function Skeleton({ className = '' }: { className?: string }) {
  return (
    <div
      className={`animate-pulse rounded-md bg-line/70 ${className}`}
      aria-hidden
    />
  )
}

export type KpiTone = 'teal' | 'blue' | 'cyan' | 'green' | 'orange' | 'amber' | 'red' | 'rose'

const TONE_ICON: Record<KpiTone, KpiIconKey> = {
  teal: 'assets',
  blue: 'laptop',
  cyan: 'webhook',
  green: 'check',
  orange: 'assigned',
  amber: 'box',
  red: 'eol',
  rose: 'warning',
}

function useCountUp(value: string, enabled: boolean) {
  const numeric = Number(String(value).replace(/,/g, ''))
  const isPlainNumber = Number.isFinite(numeric) && /^-?\d[\d,]*$/.test(String(value).trim())
  const [shown, setShown] = useState(isPlainNumber && enabled ? '0' : value)

  useEffect(() => {
    if (!isPlainNumber || !enabled) {
      setShown(value)
      return
    }
    const reduce =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduce) {
      setShown(value)
      return
    }
    const target = numeric
    const start = performance.now()
    const duration = 720
    let frame = 0
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration)
      const eased = 1 - Math.pow(1 - t, 3)
      setShown(Math.round(target * eased).toLocaleString())
      if (t < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [value, enabled, isPlainNumber, numeric])

  return shown
}

export function KpiStat({
  label,
  value,
  hint,
  foot,
  tone = 'teal',
  icon,
  linked = false,
  onClick,
  animateValue = true,
}: {
  label: string
  value: string
  hint?: string
  foot?: string
  tone?: KpiTone
  icon?: KpiIconKey
  linked?: boolean
  onClick?: () => void
  animateValue?: boolean
}) {
  const iconKey = icon || TONE_ICON[tone]
  const footLabel = foot ?? (linked || onClick ? 'View all' : 'Overview')
  const display = useCountUp(value, animateValue)
  const interactive = Boolean(onClick)

  const body = (
    <>
      <span className="nx-kpi-glow" aria-hidden />
      <KpiWatermark icon={iconKey} />
      <div className="nx-kpi-head">
        <span className="nx-kpi-badge" aria-hidden>
          <KpiIcon icon={iconKey} />
        </span>
        <span className="nx-kpi-copy">
          <span className="nx-kpi-label">{label}</span>
          {hint ? <span className="nx-kpi-hint">{hint}</span> : null}
        </span>
        {linked || interactive ? (
          <span className="nx-kpi-chip" aria-hidden>
            <KpiIcon icon="arrow" />
          </span>
        ) : null}
      </div>
      <div className="nx-kpi-main">
        <div>
          <div className="nx-kpi-num">{display}</div>
          {footLabel ? <div className="nx-kpi-foot">{footLabel}</div> : null}
        </div>
      </div>
    </>
  )

  if (interactive) {
    return (
      <button type="button" className="nx-kpi nx-kpi-action" data-tone={tone} onClick={onClick}>
        {body}
      </button>
    )
  }

  return (
    <div className="nx-kpi" data-tone={tone}>
      {body}
    </div>
  )
}

/** Accessible confirm dialog (replaces window.confirm). */
export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: {
  open: boolean
  title: string
  body: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const prev = document.activeElement as HTMLElement | null
    cancelRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
      if (e.key !== 'Tab' || !panelRef.current) return
      const focusable = panelRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      )
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      prev?.focus?.()
    }
  }, [open, onCancel])

  if (!open) return null

  return (
    <div
      className="nx-overlay fixed inset-0 z-50 flex items-center justify-center bg-ink/45 px-4 backdrop-blur-[2px]"
      role="presentation"
      onClick={onCancel}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="nx-surface-enter w-full max-w-md rounded-2xl border border-line bg-raised p-5 shadow-modal sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={titleId} className="font-display text-2xl tracking-tight">
          {title}
        </h2>
        <p className="mt-2 text-sm text-ink-secondary">{body}</p>
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <button ref={cancelRef} type="button" className={btnSecondary} onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={danger ? btnDanger : btnPrimary}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? 'Working…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

export function useConfirm() {
  const [state, setState] = useState<{
    title: string
    body: string
    confirmLabel?: string
    danger?: boolean
    resolve: (ok: boolean) => void
  } | null>(null)

  const confirm = useCallback(
    (opts: { title: string; body: string; confirmLabel?: string; danger?: boolean }) =>
      new Promise<boolean>((resolve) => {
        setState({ ...opts, resolve })
      }),
    [],
  )

  const dialog = (
    <ConfirmDialog
      open={Boolean(state)}
      title={state?.title ?? ''}
      body={state?.body ?? ''}
      confirmLabel={state?.confirmLabel}
      danger={state?.danger}
      onCancel={() => {
        state?.resolve(false)
        setState(null)
      }}
      onConfirm={() => {
        state?.resolve(true)
        setState(null)
      }}
    />
  )

  return { confirm, dialog }
}

export function schemaPreviewSample(fields: Array<{ name: string; type?: string }>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of fields) {
    const t = (f.type || 'string').toLowerCase()
    if (t === 'number' || t === 'currency' || t === 'integer' || t === 'int' || t === 'float') {
      out[f.name] = 0
    } else if (t === 'boolean' || t === 'bool') {
      out[f.name] = false
    } else if (t === 'array' || t === 'line_items') {
      out[f.name] = []
    } else if (t === 'date') {
      out[f.name] = 'DD/MM/YYYY'
    } else {
      out[f.name] = '…'
    }
  }
  return out
}

/** Extraction stage timeline for workbench feedback. */
export function StageTimeline({
  status,
  stage,
  failed,
}: {
  status: string
  stage?: string | null
  failed?: boolean
}) {
  const steps = [
    { key: 'drop', label: 'Uploaded' },
    { key: 'read', label: 'Reading' },
    { key: 'fields', label: 'Fields' },
    { key: 'extract', label: 'Extract' },
    { key: 'ready', label: 'Ready' },
  ] as const

  let active = 0
  if (['uploading', 'queued', 'processing', 'classifying', 'parsing'].includes(status)) active = 1
  else if (status === 'awaiting_selection') active = 2
  else if (['queued_extract', 'extracting'].includes(status)) active = 3
  else if (status === 'completed') active = 4
  else if (failed) active = Math.max(1, active)

  return (
    <ol className="flex flex-wrap gap-2" aria-label="Extraction progress">
      {steps.map((s, i) => {
        const done = !failed && i < active
        const current = !failed && i === active
        return (
          <li
            key={s.key}
            aria-current={current ? 'step' : undefined}
            className={`rounded-xl border px-2.5 py-1 nx-type-micro transition-colors duration-300 ${
              failed && current
                ? 'border-red-300 bg-[var(--nx-danger-bg)] text-[var(--nx-danger)]'
                : current
                  ? 'border-transparent bg-nx-primary text-white shadow-lift'
                  : done
                    ? 'border-pine/25 bg-pine-soft text-pine'
                    : 'border-line bg-paper text-ink-muted'
            }`}
          >
            {s.label}
          </li>
        )
      })}
      {stage && !failed ? (
        <li className="self-center text-xs text-ink-muted">{stage.replaceAll('_', ' ')}</li>
      ) : null}
    </ol>
  )
}
