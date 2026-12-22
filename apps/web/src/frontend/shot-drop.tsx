'use client'

import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'

export type ShotDropHandle = {
  /** Arm the sling with files (does not upload until a scored shot). */
  arm: (files: FileList | File[] | null) => void
  /** @deprecated alias of arm — kept for callers */
  shoot: (files: FileList | File[] | null) => void
}

type Pt = { x: number; y: number }

const MAX_PULL = 118
const POWER = 0.235
const GRAVITY = 0.62
const TRAIL_DOTS = 16
const HOOP_HIT_R = 34

function dist(a: Pt, b: Pt) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function clampPull(rest: Pt, pointer: Pt, max = MAX_PULL): Pt {
  const dx = pointer.x - rest.x
  const dy = pointer.y - rest.y
  const d = Math.hypot(dx, dy) || 1
  if (d <= max) return pointer
  const t = max / d
  return { x: rest.x + dx * t, y: rest.y + dy * t }
}

function launchVelocity(rest: Pt, pull: Pt) {
  return {
    vx: (rest.x - pull.x) * POWER,
    vy: (rest.y - pull.y) * POWER,
  }
}

function predictPath(start: Pt, vx: number, vy: number, steps = TRAIL_DOTS): Pt[] {
  const out: Pt[] = []
  let x = start.x
  let y = start.y
  const tvx = vx
  let tvy = vy
  for (let i = 0; i < steps; i++) {
    x += tvx
    y += tvy
    tvy += GRAVITY
    out.push({ x, y })
  }
  return out
}

function fileBadge(name?: string) {
  const ext = (name?.split('.').pop() || 'PDF').slice(0, 4).toUpperCase()
  if (['PNG', 'JPG', 'JPEG', 'WEBP', 'TIFF', 'TIF'].includes(ext)) return ext === 'JPEG' ? 'JPG' : ext
  return 'PDF'
}

function toFileList(files: FileList | File[] | null): File[] {
  if (!files) return []
  return Array.isArray(files) ? files.filter(Boolean) : Array.from(files)
}

export const ShotDropCourt = forwardRef<
  ShotDropHandle,
  {
    active: boolean
    hot: boolean
    busy: boolean
    uploadedCount?: number
    children?: ReactNode
    onFiles: (files: FileList | File[]) => void
    onPickFiles: () => void
    onPickCamera: () => void
    showCamera?: boolean
  }
>(function ShotDropCourt(
  {
    active,
    hot,
    busy,
    uploadedCount = 0,
    children,
    onFiles,
    onPickFiles,
    onPickCamera,
    showCamera = true,
  },
  ref,
) {
  const courtRef = useRef<HTMLDivElement>(null)
  const hoopRef = useRef<HTMLDivElement>(null)
  const restRef = useRef<Pt>({ x: 96, y: 220 })
  const pullRef = useRef<Pt | null>(null)
  const flyingRef = useRef(false)
  const ammoRef = useRef<File[]>([])
  const rafRef = useRef<number | null>(null)

  const [ammo, setAmmo] = useState<File[]>([])
  const [rest, setRest] = useState<Pt>({ x: 96, y: 220 })
  const [pull, setPull] = useState<Pt | null>(null)
  const [trail, setTrail] = useState<Pt[]>([])
  const [flight, setFlight] = useState<Pt | null>(null)
  const [netPulse, setNetPulse] = useState(false)
  const [missFlash, setMissFlash] = useState(false)
  const [hint, setHint] = useState('Grab the file, pull away from the hoop, then release.')
  const titleId = useId()

  const armed = ammo.length > 0
  const label = armed ? fileBadge(ammo[0]?.name) : 'PDF'
  const inFlight = !!flight
  const blocked = busy || inFlight

  const measure = useCallback(() => {
    const court = courtRef.current
    if (!court) return
    const w = court.clientWidth
    const h = court.clientHeight
    const next = { x: Math.max(56, w * 0.22), y: Math.max(160, h - 36) }
    restRef.current = next
    setRest(next)
  }, [])

  useEffect(() => {
    measure()
    const court = courtRef.current
    if (!court || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => measure())
    ro.observe(court)
    return () => ro.disconnect()
  }, [measure, active])

  const hoopCenter = useCallback((): Pt => {
    const court = courtRef.current
    const hoop = hoopRef.current
    if (!court || !hoop) return { x: 200, y: 90 }
    const c = court.getBoundingClientRect()
    const h = hoop.getBoundingClientRect()
    return {
      x: h.left + h.width / 2 - c.left,
      // Aim for the rim opening (lower half of the hoop SVG).
      y: h.top + h.height * 0.62 - c.top,
    }
  }, [])

  const localPoint = useCallback((clientX: number, clientY: number): Pt => {
    const court = courtRef.current
    if (!court) return { x: clientX, y: clientY }
    const r = court.getBoundingClientRect()
    return {
      x: Math.min(Math.max(0, clientX - r.left), r.width),
      y: Math.min(Math.max(0, clientY - r.top), r.height),
    }
  }, [])

  const arm = useCallback((files: FileList | File[] | null) => {
    const list = toFileList(files)
    if (list.length === 0) return
    ammoRef.current = list
    setAmmo(list)
    setHint(
      list.length === 1
        ? `${list[0].name} locked in — pull back and release at the hoop.`
        : `${list.length} files locked in — pull back and release at the hoop.`,
    )
    setMissFlash(false)
    setPull(null)
    setTrail([])
    setFlight(null)
  }, [])

  useImperativeHandle(ref, () => ({ arm, shoot: arm }), [arm])

  const scoreAndExtract = useCallback(() => {
    const files = ammoRef.current
    setNetPulse(true)
    window.setTimeout(() => setNetPulse(false), 700)
    flyingRef.current = false
    setFlight(null)
    setPull(null)
    setTrail([])
    if (files.length > 0) {
      setHint('Swish! Starting extraction…')
      onFiles(files)
      ammoRef.current = []
      setAmmo([])
      return
    }
    setHint('Nice shot — pick a document to extract.')
    onPickFiles()
  }, [onFiles, onPickFiles])

  const resetToRest = useCallback((message?: string) => {
    flyingRef.current = false
    setFlight(null)
    setPull(null)
    pullRef.current = null
    setTrail([])
    if (message) setHint(message)
  }, [])

  const launch = useCallback(
    (from: Pt) => {
      if (flyingRef.current || busy) return
      const r = restRef.current
      const pullDist = dist(r, from)
      if (pullDist < 18) {
        resetToRest(armed ? 'Pull farther to build power.' : 'Pull back, then release.')
        return
      }

      const { vx, vy } = launchVelocity(r, from)
      flyingRef.current = true
      setPull(null)
      pullRef.current = null
      setTrail([])
      setMissFlash(false)

      const hoop = hoopCenter()
      let x = from.x
      let y = from.y
      const tvx = vx
      let tvy = vy
      let frames = 0
      let scored = false

      const tick = () => {
        frames += 1
        x += tvx
        y += tvy
        tvy += GRAVITY
        setFlight({ x, y })

        // Score when the doc passes through the rim on the way down (or close enough).
        if (dist({ x, y }, hoop) <= HOOP_HIT_R && (tvy > -0.15 || frames > 10)) {
          scored = true
        }

        const court = courtRef.current
        const out =
          !court ||
          x < -40 ||
          x > court.clientWidth + 40 ||
          y > court.clientHeight + 60 ||
          frames > 160

        if (scored) {
          setFlight(hoop)
          scoreAndExtract()
          return
        }
        if (out) {
          setMissFlash(true)
          resetToRest(
            armed
              ? 'Missed the hoop — pull again and aim for the rim.'
              : 'Missed — pull toward the hoop, then release.',
          )
          return
        }
        rafRef.current = window.requestAnimationFrame(tick)
      }

      rafRef.current = window.requestAnimationFrame(tick)
    },
    [armed, busy, hoopCenter, resetToRest, scoreAndExtract],
  )

  useEffect(() => {
    return () => {
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current)
    }
  }, [])

  function onPointerDown(e: ReactPointerEvent<HTMLButtonElement>) {
    if (blocked) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const p = clampPull(restRef.current, localPoint(e.clientX, e.clientY))
    pullRef.current = p
    setPull(p)
    const { vx, vy } = launchVelocity(restRef.current, p)
    setTrail(predictPath(p, vx, vy))
    setHint('Pull away to charge — dotted path shows the arc.')
  }

  function onPointerMove(e: ReactPointerEvent<HTMLButtonElement>) {
    if (!pullRef.current || flyingRef.current) return
    const p = clampPull(restRef.current, localPoint(e.clientX, e.clientY))
    pullRef.current = p
    setPull(p)
    const { vx, vy } = launchVelocity(restRef.current, p)
    setTrail(predictPath(p, vx, vy))
  }

  function onPointerUp(e: ReactPointerEvent<HTMLButtonElement>) {
    if (!pullRef.current || flyingRef.current) return
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      /* already released */
    }
    const from = pullRef.current
    pullRef.current = null
    launch(from)
  }

  function onPointerCancel() {
    if (flyingRef.current) return
    pullRef.current = null
    setPull(null)
    setTrail([])
  }

  function onDragOver(e: DragEvent) {
    e.preventDefault()
    e.stopPropagation()
  }

  function onDrop(e: DragEvent) {
    e.preventDefault()
    e.stopPropagation()
    if (busy) return
    arm(e.dataTransfer.files)
  }

  const docPos = flight ?? pull ?? rest
  const pulling = !!pull && !flight
  const power = pull ? Math.min(1, dist(rest, pull) / MAX_PULL) : 0
  const bandLeft = { x: rest.x - 22, y: rest.y - 8 }
  const bandRight = { x: rest.x + 22, y: rest.y - 8 }

  if (!active) return <>{children}</>

  return (
    <div
      ref={courtRef}
      className={`nx-shot ${hot ? 'is-hot' : ''} ${busy ? 'is-busy' : ''} ${pulling ? 'is-pulling' : ''} ${inFlight ? 'is-flying' : ''} ${missFlash ? 'is-miss' : ''} ${armed ? 'is-armed' : ''}`}
      onDragOver={onDragOver}
      onDrop={onDrop}
      aria-labelledby={titleId}
    >
      <div className="nx-shot-top">
        <div className="min-w-0 text-left">
          <h3 id={titleId} className="nx-shot-title">
            Upload files
          </h3>
          <p className="nx-shot-sub">Click the document, pull back, release.</p>
        </div>
        <span className="nx-shot-count" aria-live="polite">
          Uploaded {uploadedCount}
        </span>
      </div>

      <div className="nx-shot-board" role="presentation">
        <div className="nx-shot-board-inner">
          <span className="nx-shot-upload-ico" aria-hidden>
            <svg viewBox="0 0 24 24" width="28" height="28" fill="none">
              <path
                d="M12 16V5M8 9l4-4 4 4M5 19h14"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <p className="nx-shot-board-copy">
            {armed ? 'Sling it through the hoop to extract.' : 'Load a file, then slingshot the hoop.'}
          </p>
          <div className="nx-shot-actions">
            <button type="button" className="nx-shot-btn" disabled={blocked} onClick={onPickFiles}>
              {armed ? 'Swap file' : 'Load document'}
            </button>
            {showCamera ? (
              <button type="button" className="nx-shot-btn is-ghost" disabled={blocked} onClick={onPickCamera}>
                Camera
              </button>
            ) : null}
          </div>
          <p className="nx-shot-hint" role="status">
            {hint}
          </p>
        </div>

        <div
          ref={hoopRef}
          className={`nx-shot-hoop ${netPulse ? 'is-swish' : ''} ${pulling || hot ? 'is-aim' : ''}`}
          aria-hidden
        >
          <svg className="nx-shot-hoop-svg" viewBox="0 0 200 150" fill="none">
            {/* backboard */}
            <rect x="28" y="8" width="144" height="78" rx="6" fill="#f7f9fc" stroke="#d5dbe3" strokeWidth="3" />
            <rect x="68" y="28" width="64" height="42" rx="2" fill="none" stroke="#f2761c" strokeWidth="3.5" />
            <rect x="88" y="42" width="24" height="16" rx="1" fill="none" stroke="#f2761c" strokeWidth="2.5" />
            {/* bracket */}
            <path d="M86 86v10h28v-10" stroke="#8b93a0" strokeWidth="4" strokeLinejoin="round" />
            <path d="M78 96h44" stroke="#6d7582" strokeWidth="5" strokeLinecap="round" />
            {/* rim */}
            <ellipse cx="100" cy="100" rx="46" ry="10" fill="#ff8a2b" stroke="#d85a0a" strokeWidth="3" />
            <ellipse cx="100" cy="98" rx="40" ry="7" fill="#ffb06a" opacity="0.55" />
            <ellipse cx="100" cy="100" rx="34" ry="6.5" fill="none" stroke="#c24c08" strokeWidth="2.5" />
            {/* net — diamond mesh */}
            <g className="nx-shot-net-mesh" stroke="#b7bfc8" strokeWidth="1.6" strokeLinecap="round">
              <path d="M66 104 L74 118 L66 132" />
              <path d="M78 104 L86 118 L78 134" />
              <path d="M90 104 L100 120 L90 136" />
              <path d="M110 104 L100 120 L110 136" />
              <path d="M122 104 L114 118 L122 134" />
              <path d="M134 104 L126 118 L134 132" />
              <path d="M66 104 H134" />
              <path d="M70 111 H130" />
              <path d="M74 118 H126" />
              <path d="M78 125 H122" />
              <path d="M82 132 H118" />
              <path d="M74 118 L86 118 L90 125 L100 125 L110 125 L114 118 L126 118" />
              <path d="M78 134 L90 136 L100 138 L110 136 L122 134" />
            </g>
          </svg>
        </div>
      </div>

      {/* Sling pegs + elastic bands */}
      <span className="nx-shot-peg is-left" style={{ left: bandLeft.x, top: bandLeft.y }} aria-hidden />
      <span className="nx-shot-peg is-right" style={{ left: bandRight.x, top: bandRight.y }} aria-hidden />
      {pulling ? (
        <svg className="nx-shot-bands" aria-hidden>
          <line
            x1={bandLeft.x}
            y1={bandLeft.y}
            x2={docPos.x}
            y2={docPos.y}
            className="nx-shot-band"
          />
          <line
            x1={bandRight.x}
            y1={bandRight.y}
            x2={docPos.x}
            y2={docPos.y}
            className="nx-shot-band"
          />
        </svg>
      ) : null}

      {/* Predicted trajectory while pulling */}
      {pulling && trail.length > 0 ? (
        <svg className="nx-shot-trail" aria-hidden>
          {trail.map((p, i) => (
            <circle
              key={i}
              cx={p.x}
              cy={p.y}
              r={5.2 - (i / trail.length) * 3.2}
              className="nx-shot-trail-dot"
              style={{ opacity: 0.9 - (i / trail.length) * 0.7 }}
            />
          ))}
        </svg>
      ) : null}

      {pulling ? (
        <div className="nx-shot-power" aria-hidden>
          <span style={{ width: `${Math.round(power * 100)}%` }} />
        </div>
      ) : null}

      <button
        type="button"
        className={`nx-shot-doc ${pulling ? 'is-pulling' : ''} ${flight ? 'is-flight' : ''} ${armed ? 'is-armed' : 'is-demo'}`}
        style={{ left: docPos.x, top: docPos.y }}
        disabled={blocked}
        aria-label={
          armed
            ? `Slingshot ${ammo[0]?.name || 'document'}. Press and drag back, then release.`
            : 'Slingshot demo. Press and drag back toward the hoop, then release.'
        }
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
      >
        <span className="nx-shot-doc-badge">{label}</span>
        <span className="nx-shot-hand" aria-hidden />
      </button>

      {children}
    </div>
  )
})
