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
 *
 * Measures with getBoundingClientRect so nested wrappers (e.g. CoachPulse)
 * do not break pill position the way offsetLeft/offsetTop would.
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
    if (!row || activeKey == null || activeKey === '') return undefined

    const btn = row.querySelector(
      `[data-chip="${CSS.escape(String(activeKey))}"]`,
    ) as HTMLElement | null
    if (!btn) {
      setBox(null)
      return undefined
    }

    const measure = () => {
      const rowRect = row.getBoundingClientRect()
      const btnRect = btn.getBoundingClientRect()
      setBox({
        left: btnRect.left - rowRect.left + row.scrollLeft,
        top: btnRect.top - rowRect.top + row.scrollTop,
        width: btnRect.width,
        height: btnRect.height,
      })
    }

    measure()
    // Remeasure after layout/fonts/images settle (icons change chip width).
    const raf1 = window.requestAnimationFrame(() => {
      measure()
      window.requestAnimationFrame(measure)
    })
    const t = window.setTimeout(measure, 120)
    const t2 = window.setTimeout(measure, 400)

    btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })

    const ro = new ResizeObserver(measure)
    ro.observe(row)
    ro.observe(btn)
    window.addEventListener('resize', measure)

    const imgs = Array.from(btn.querySelectorAll('img'))
    imgs.forEach((img) => {
      if (!img.complete) img.addEventListener('load', measure, { once: true })
    })

    return () => {
      window.cancelAnimationFrame(raf1)
      window.clearTimeout(t)
      window.clearTimeout(t2)
      ro.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [activeKey, children])

  const track = (
    <div
      ref={rowRef}
      className={scroll ? `relative flex w-max min-w-full ${trackClassName}` : `relative ${className}`}
      {...(scroll ? {} : rest)}
    >
      {box ? (
        <span
          aria-hidden
          className={`nx-slide-pill pointer-events-none absolute z-0 transition-[left,top,width,height] duration-[575ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${pillClassName}`}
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
