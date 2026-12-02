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
    if (!row || activeKey == null || activeKey === '') return undefined
    const btn = row.querySelector(`[data-chip="${CSS.escape(String(activeKey))}"]`) as HTMLElement | null
    if (!btn) {
      setBox(null)
      return undefined
    }
    const measure = () => {
      setBox({
        left: btn.offsetLeft,
        top: btn.offsetTop,
        width: btn.offsetWidth,
        height: btn.offsetHeight,
      })
    }
    measure()
    // Keep the active chip visible inside horizontally scrolling tracks (mobile/tablet).
    btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
    const ro = new ResizeObserver(measure)
    ro.observe(row)
    ro.observe(btn)
    return () => ro.disconnect()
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
