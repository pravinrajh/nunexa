'use client'

import { useEffect, useId, useRef, useState } from 'react'

type CameraCaptureProps = {
  open: boolean
  onClose: () => void
  onCapture: (file: File) => void
}

export function CameraCapture({ open, onClose, onCapture }: CameraCaptureProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const titleId = useId()

  useEffect(() => {
    if (!open) return
    let cancelled = false
    setError(null)
    setReady(false)

    ;(async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('Camera is not available in this browser. Use Load document instead.')
        return
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1600 },
            height: { ideal: 1200 },
          },
        })
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        streamRef.current = stream
        const video = videoRef.current
        if (video) {
          video.srcObject = stream
          await video.play()
          setReady(true)
        }
      } catch {
        if (!cancelled) {
          setError('Could not open the camera. Check browser permissions, then try again.')
        }
      }
    })()

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)

    return () => {
      cancelled = true
      window.removeEventListener('keydown', onKey)
      streamRef.current?.getTracks().forEach((t) => t.stop())
      streamRef.current = null
      if (videoRef.current) videoRef.current.srcObject = null
    }
  }, [open, onClose])

  async function snap() {
    const video = videoRef.current
    if (!video || !ready || busy) return
    setBusy(true)
    try {
      const w = video.videoWidth || 1280
      const h = video.videoHeight || 720
      const canvas = document.createElement('canvas')
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('canvas')
      ctx.drawImage(video, 0, 0, w, h)
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92))
      if (!blob) throw new Error('blob')
      const file = new File([blob], `camera-${Date.now()}.jpg`, { type: 'image/jpeg' })
      onCapture(file)
      onClose()
    } catch {
      setError('Could not capture the photo. Try again.')
    } finally {
      setBusy(false)
    }
  }

  if (!open) return null

  return (
    <div className="nx-overlay fixed inset-0 z-[70] flex items-end justify-center bg-ink/50 px-3 py-3 sm:items-center" role="presentation" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="nx-surface-enter w-full max-w-lg overflow-hidden rounded-2xl border border-line bg-raised shadow-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3 sm:px-5">
          <div>
            <h2 id={titleId} className="font-display text-xl font-bold tracking-tight">
              Camera scan
            </h2>
            <p className="mt-0.5 text-xs text-ink-muted">Point at the document, then snap.</p>
          </div>
          <button type="button" className="nx-shot-btn is-ghost !min-h-9 !px-3" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="bg-ink p-3 sm:p-4">
          <div className="relative aspect-[4/3] overflow-hidden rounded-xl bg-black">
            <video ref={videoRef} playsInline muted className="h-full w-full object-cover" />
            {!ready && !error ? (
              <p className="absolute inset-0 grid place-items-center text-sm text-white/80">Opening camera…</p>
            ) : null}
            {error ? (
              <p className="absolute inset-0 grid place-items-center px-6 text-center text-sm text-red-200">{error}</p>
            ) : null}
            <span className="pointer-events-none absolute inset-6 rounded-lg border border-white/35" aria-hidden />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 px-4 py-3 sm:px-5">
          <button type="button" className="nx-shot-btn is-ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="nx-shot-btn" disabled={!ready || !!error || busy} onClick={() => void snap()}>
            {busy ? 'Capturing…' : 'Snap photo'}
          </button>
        </div>
      </div>
    </div>
  )
}
