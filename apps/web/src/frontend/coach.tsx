'use client'

import {
  useCallback,
  useEffect,
  useId,
  useState,
  type ReactNode,
} from 'react'

const STORAGE_KEY = 'nunexa_coach_v1'

type CoachFlags = {
  dismissed: string[]
  seenSuccess: boolean
  tourDone: boolean
}

function readFlags(): CoachFlags {
  if (typeof window === 'undefined') {
    return { dismissed: [], seenSuccess: false, tourDone: false }
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { dismissed: [], seenSuccess: false, tourDone: false }
    const parsed = JSON.parse(raw) as Partial<CoachFlags>
    return {
      dismissed: Array.isArray(parsed.dismissed) ? parsed.dismissed : [],
      seenSuccess: Boolean(parsed.seenSuccess),
      tourDone: Boolean(parsed.tourDone),
    }
  } catch {
    return { dismissed: [], seenSuccess: false, tourDone: false }
  }
}

function writeFlags(next: CoachFlags) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    /* ignore */
  }
}

export function useCoach() {
  const [flags, setFlags] = useState<CoachFlags>({
    dismissed: [],
    seenSuccess: false,
    tourDone: false,
  })
  const [ready, setReady] = useState(false)

  useEffect(() => {
    setFlags(readFlags())
    setReady(true)
  }, [])

  const dismiss = useCallback((id: string) => {
    setFlags((prev) => {
      if (prev.dismissed.includes(id)) return prev
      const next = { ...prev, dismissed: [...prev.dismissed, id] }
      writeFlags(next)
      return next
    })
  }, [])

  const markSuccess = useCallback(() => {
    setFlags((prev) => {
      if (prev.seenSuccess) return prev
      const next = { ...prev, seenSuccess: true }
      writeFlags(next)
      return next
    })
  }, [])

  const finishTour = useCallback(() => {
    setFlags((prev) => {
      const next = { ...prev, tourDone: true }
      writeFlags(next)
      return next
    })
  }, [])

  const isDismissed = useCallback(
    (id: string) => flags.dismissed.includes(id),
    [flags.dismissed],
  )

  return { ready, flags, dismiss, markSuccess, finishTour, isDismissed }
}

const DROP_LINES = [
  'Drop your documents on me — I’ll extract the juice for you.',
  'PDF, photo, scan… I’m hungry for paperwork.',
  'Slide a file in. I’ll find the valuable bits.',
  'Come on — drop it here and watch the magic.',
]

const WORK_LINES = [
  'Reading every corner… almost there.',
  'Squeezing numbers, names, and totals…',
  'Hang tight — the good stuff is coming.',
]

const TADA_LINES = [
  'Tadaaa! Here are your most valuable details.',
  'Boom — extracted and ready to keep.',
  'That’s the juice. Review, tweak, then download.',
]

export function FallingArrows({ active = true }: { active?: boolean }) {
  if (!active) return null
  return (
    <div className="nx-fall-arrows" aria-hidden>
      {Array.from({ length: 7 }).map((_, i) => (
        <span key={i} className="nx-fall-arrow" style={{ ['--i' as string]: i }}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none">
            <path
              d="M12 4v12M7 12l5 6 5-6"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      ))}
    </div>
  )
}

const COACH_ICON: Record<'teal' | 'green' | 'orange' | 'rose', string> = {
  teal: 'coach-face.png',
  green: 'success.png',
  orange: 'clock.png',
  rose: 'warning.png',
}

export function CoachBubble({
  lines,
  tone = 'teal',
  className = '',
}: {
  lines: string[]
  tone?: 'teal' | 'green' | 'orange' | 'rose'
  className?: string
}) {
  const [idx, setIdx] = useState(0)
  useEffect(() => {
    if (lines.length < 2) return
    const id = window.setInterval(() => {
      setIdx((v) => (v + 1) % lines.length)
    }, 4200)
    return () => window.clearInterval(id)
  }, [lines])

  return (
    <div className={`nx-coach-bubble ${className}`} data-tone={tone} role="status">
      <span className="nx-coach-face" aria-hidden>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`/raghul_icons/${COACH_ICON[tone]}`} alt="" width={40} height={40} draggable={false} />
      </span>
      <p key={idx} className="nx-coach-line">
        {lines[idx]}
      </p>
    </div>
  )
}

const FINGER_SRC: Record<'finger' | 'drop' | 'check' | 'assets' | 'users' | 'building', string> = {
  finger: 'finger-up.png',
  drop: 'finger-up.png',
  check: 'success.png',
  assets: 'documents.png',
  users: 'users.png',
  building: 'building.png',
}

/** macOS-dock style magnified finger / sticker cue. */
export function FingerPointer({
  label,
  placement = 'below',
  className = '',
  icon = 'finger',
}: {
  label: string
  placement?: 'below' | 'above' | 'left' | 'right'
  className?: string
  icon?: 'finger' | 'drop' | 'check' | 'assets' | 'users' | 'building'
}) {
  return (
    <div className={`nx-dock-cue ${className}`} data-place={placement}>
      <span className="nx-dock-cue-icon" aria-hidden>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={`/raghul_icons/${FINGER_SRC[icon]}`} alt="" width={96} height={96} draggable={false} />
      </span>
      <span className="nx-dock-cue-label">{label}</span>
    </div>
  )
}

/** macOS-dock style bounce / attention pulse around a control */
export function CoachPulse({
  active,
  children,
  className = '',
}: {
  active: boolean
  children: ReactNode
  className?: string
}) {
  return (
    <span className={`nx-coach-pulse-wrap ${active ? 'is-live' : ''} ${className}`}>
      {active ? <span className="nx-coach-pulse-ring" aria-hidden /> : null}
      {children}
    </span>
  )
}

export function DropCoach({
  dragOver,
  busy,
}: {
  dragOver: boolean
  busy: boolean
}) {
  const lines = busy ? WORK_LINES : dragOver ? ['Yes! Drop it — I’ve got this.'] : DROP_LINES
  return (
    <div className={`nx-drop-coach ${dragOver ? 'is-hot' : ''} ${busy ? 'is-busy' : ''}`}>
      {!busy && <FallingArrows active={!dragOver} />}
      <CoachBubble lines={lines} tone={busy ? 'orange' : dragOver ? 'green' : 'teal'} />
    </div>
  )
}

export function TadaBanner({
  onDismiss,
  onOpenDocuments,
  onDownloadHint,
}: {
  onDismiss?: () => void
  onOpenDocuments?: () => void
  onDownloadHint?: boolean
}) {
  return (
    <div className="nx-tada" role="status">
      <div className="nx-tada-burst" aria-hidden>
        {Array.from({ length: 10 }).map((_, i) => (
          <span key={i} style={{ ['--i' as string]: i }} />
        ))}
      </div>
      <CoachBubble lines={TADA_LINES} tone="green" />
      <div className="nx-tada-actions">
        {onDownloadHint ? (
          <FingerPointer label="Download Excel / CSV / Word below" placement="below" />
        ) : null}
        {onOpenDocuments ? (
          <button type="button" className="nx-tada-link" onClick={onOpenDocuments}>
            See it on your Documents shelf →
          </button>
        ) : null}
        {onDismiss ? (
          <button type="button" className="nx-tada-dismiss" onClick={onDismiss}>
            Got it
          </button>
        ) : null}
      </div>
    </div>
  )
}

export function FeatureTour({
  open,
  onClose,
  onGoStudio,
  onGoDocuments,
  onGoWorkspace,
}: {
  open: boolean
  onClose: () => void
  onGoStudio: () => void
  onGoDocuments: () => void
  onGoWorkspace: () => void
}) {
  const titleId = useId()
  if (!open) return null
  return (
    <div className="nx-tour" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="nx-tour-card nx-surface-enter">
        <p className="nx-kicker">Quick tour</p>
        <h2 id={titleId} className="mt-1 font-display text-2xl font-bold tracking-tight">
          Nunexa talks you through it
        </h2>
        <ol className="nx-tour-steps">
          <li>
            <strong>Studio</strong> — drop files; Nunexa extracts the juice.
            <button type="button" onClick={onGoStudio} className="nx-tour-go">
              Go
            </button>
          </li>
          <li>
            <strong>Documents</strong> — your shelf of extracts, exports, and history.
            <button type="button" onClick={onGoDocuments} className="nx-tour-go">
              Go
            </button>
          </li>
          <li>
            <strong>Workspace</strong> — schemas, team, billing, and API hooks.
            <button type="button" onClick={onGoWorkspace} className="nx-tour-go">
              Go
            </button>
          </li>
        </ol>
        <button type="button" className="nx-tour-close" onClick={onClose}>
          Start exploring
        </button>
      </div>
    </div>
  )
}
