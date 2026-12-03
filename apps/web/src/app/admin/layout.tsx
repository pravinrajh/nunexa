'use client'

import { useMemo, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Menu, X } from 'lucide-react'
import { btnSecondarySm, focusRing } from '@/frontend/ui'
import { KpiIcon, type KpiIconKey } from '@/frontend/kpi-icons'
import { SceneBg } from '@/frontend/scene-bg'
import { SlidingChipRow } from '@/frontend/sliding-chip-row'

const NAV: { href: string; label: string; short: string; icon: KpiIconKey }[] = [
  { href: '/admin', label: 'Overview', short: 'Home', icon: 'building' },
  { href: '/admin/organizations', label: 'Organisations', short: 'Orgs', icon: 'building' },
  { href: '/admin/users', label: 'Users', short: 'Users', icon: 'users' },
  { href: '/admin/jobs', label: 'Jobs', short: 'Jobs', icon: 'assets' },
  { href: '/admin/payments', label: 'Payments', short: 'Pay', icon: 'billing' },
  { href: '/admin/audit', label: 'Audit', short: 'Audit', icon: 'key' },
  { href: '/admin/health', label: 'Health', short: 'Health', icon: 'check' },
]

function navActive(pathname: string | null, href: string) {
  if (!pathname) return false
  if (href === '/admin') return pathname === '/admin'
  return pathname === href || pathname.startsWith(`${href}/`)
}

export default function AdminLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const [menuOpen, setMenuOpen] = useState(false)
  const activeKey = useMemo(
    () => NAV.find((item) => navActive(pathname, item.href))?.href ?? '/admin',
    [pathname],
  )

  return (
    <div className="nx-atmosphere min-h-screen text-ink">
      <SceneBg />
      <header className="sticky top-0 z-20 border-b border-line bg-[color-mix(in_srgb,var(--nx-surface-raised)_90%,transparent)] backdrop-blur-xl">
        <div className="nx-shell flex items-center justify-between gap-2 py-3 sm:gap-3 sm:py-3.5">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <button
              type="button"
              className={`${btnSecondarySm} lg:hidden`}
              aria-expanded={menuOpen}
              aria-controls="admin-mobile-nav"
              aria-label={menuOpen ? 'Close navigation' : 'Open navigation'}
              onClick={() => setMenuOpen((v) => !v)}
            >
              {menuOpen ? <X size={16} /> : <Menu size={16} />}
            </button>
            <Link href="/admin" className={`flex min-w-0 items-center gap-2.5 rounded-xl ${focusRing}`}>
              <span className="nx-brand-mark" aria-hidden>
                N
              </span>
              <span className="min-w-0">
                <span className="block truncate font-display text-lg font-bold tracking-tight sm:text-xl">
                  Nunexa Admin
                </span>
                <span className="mt-1 hidden nx-type-micro text-brand-teal sm:block">Platform control</span>
              </span>
            </Link>
            <span className="hidden rounded-full bg-nx-primary px-2.5 py-0.5 nx-type-micro text-white sm:inline">
              Platform
            </span>
          </div>

          <nav
            className="nx-admin-nav hidden min-w-0 flex-1 lg:block"
            aria-label="Admin sections"
          >
            <SlidingChipRow
              activeKey={activeKey}
              scroll
              className="nx-admin-nav-track"
              trackClassName="gap-1"
              pillClassName="shadow-soft"
            >
              {NAV.map((item) => {
                const active = item.href === activeKey
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    data-chip={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={`nx-admin-nav-item relative z-[1] ${focusRing} ${active ? 'is-active' : ''}`}
                  >
                    <KpiIcon icon={item.icon} size={26} className="nx-chip-ico" />
                    <span className="truncate">{item.label}</span>
                  </Link>
                )
              })}
            </SlidingChipRow>
          </nav>

          <Link href="/" className={`${btnSecondarySm} shrink-0`}>
            <span className="sm:hidden">App</span>
            <span className="hidden sm:inline">← Workspace</span>
          </Link>
        </div>

        {menuOpen ? (
          <div
            id="admin-mobile-nav"
            className="border-t border-line bg-card px-3 py-3 lg:hidden"
            role="navigation"
            aria-label="Admin mobile"
          >
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {NAV.map((item) => {
                const active = navActive(pathname, item.href)
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => setMenuOpen(false)}
                    className={`inline-flex items-center gap-2 rounded-xl px-3 py-2.5 text-sm ${focusRing} ${
                      active ? 'bg-ink text-paper' : 'text-ink hover:bg-paper'
                    }`}
                  >
                    <KpiIcon icon={item.icon} size={24} className="nx-chip-ico" />
                    <span className="truncate">{item.short}</span>
                  </Link>
                )
              })}
            </div>
          </div>
        ) : null}

        <div className="border-t border-line/80 px-3 py-2 lg:hidden">
          <SlidingChipRow
            activeKey={activeKey}
            scroll
            className="nx-admin-nav-track"
            trackClassName="gap-1"
            pillClassName="shadow-soft"
            aria-label="Admin sections"
            role="navigation"
          >
            {NAV.map((item) => {
              const active = item.href === activeKey
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  data-chip={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={`nx-admin-nav-item relative z-[1] ${focusRing} ${active ? 'is-active' : ''}`}
                >
                  <KpiIcon icon={item.icon} size={22} className="nx-chip-ico" />
                  <span>{item.short}</span>
                </Link>
              )
            })}
          </SlidingChipRow>
        </div>
      </header>

      <main className="nx-shell nx-surface-enter py-4 sm:py-6 md:py-8">{children}</main>
    </div>
  )
}
