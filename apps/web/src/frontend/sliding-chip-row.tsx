'use client'

import {
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
} from 'react'

/**
 * Selected chip/tab highlight that glides between options — same motion as
 * Raghul_LMS RMCQuote SlidingChipRow (575ms, cubic-bezier(0.22, 1, 0.36, 1)).
 * Children buttons must set `data-chip` to the same value as `activeKey`.
 */
export function SlidingChipRow({
  activeKey,
  pillClassName = '',
  className = '',
  trackClassName = '',
  scroll = false,
  children,
  ...rest
}: {
  activeKey: string | null | undefined
  pillClassName?: string
  className?: string
  trackClassName?: string
  scroll?: boolean
  children: ReactNode
} & HTMLAttributes<HTMLDivElement>) {
  const rowRef = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number } | null>(
    null,
  )

  useLayoutEffect(() => {
    const row = rowRef.current
    if (!row || activeKey == null || activeKey === '') {
      setBox(null)
      return undefined
    }

    const measure = () => {
      const btn = row.querySelector(
        `[data-chip="${CSS.escape(String(activeKey))}"]`,
      ) as HTMLElement | null
      if (!btn) {
        setBox(null)
        return
      }
      // Hidden tracks (e.g. md:hidden nav) report 0×0 — skip so we don't pin a dead pill.
      if (btn.offsetWidth < 1 || btn.offsetHeight < 1) {
        setBox(null)
        return
      }

      // offset* is relative to the padding box of the positioned row — matches absolute pill.
      if (btn.offsetParent === row) {
        setBox({
          left: btn.offsetLeft,
          top: btn.offsetTop,
          width: btn.offsetWidth,
          height: btn.offsetHeight,
        })
        return
      }

      // Fallback when an intermediate wrapper becomes the offsetParent.
      const rowRect = row.getBoundingClientRect()
      const btnRect = btn.getBoundingClientRect()
      const cs = getComputedStyle(row)
      const borderLeft = parseFloat(cs.borderLeftWidth) || 0
      const borderTop = parseFloat(cs.borderTopWidth) || 0
      setBox({
        left: btnRect.left - rowRect.left - borderLeft + row.scrollLeft,
        top: btnRect.top - rowRect.top - borderTop + row.scrollTop,
        width: btnRect.width,
        height: btnRect.height,
      })
    }

    measure()

    // Only auto-scroll inside intentionally scrollable chip tracks (mobile filters).
    if (scroll) {
      const btn = row.querySelector(
        `[data-chip="${CSS.escape(String(activeKey))}"]`,
      ) as HTMLElement | null
      btn?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
    }

    const ro = new ResizeObserver(measure)
    ro.observe(row)
    const btn = row.querySelector(
      `[data-chip="${CSS.escape(String(activeKey))}"]`,
    ) as HTMLElement | null
    if (btn) ro.observe(btn)

    // Re-measure after fonts/layout settle without depending on `children` identity
    // (that re-ran the effect every parent render and killed the 575ms glide).
    const raf = requestAnimationFrame(measure)
    window.addEventListener('resize', measure)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [activeKey, scroll])

  const track = (
    <div
      ref={rowRef}
      className={scroll ? `relative flex w-max min-w-full ${trackClassName}` : `relative ${className}`}
      {...(scroll ? {} : rest)}
    >
      {box ? (
        <span
          aria-hidden
          className={`nx-slide-pill pointer-events-none absolute z-0 ${pillClassName}`}
          style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
        />
      ) : null}
      {children}
    </div>
  )

  if (!scroll) return track
  return (
    <div className={`overflow-x-auto ${className}`} {...rest}>
      {track}
    </div>
  )
}
