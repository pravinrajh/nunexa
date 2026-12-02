import type { ReactNode } from 'react'
import Link from 'next/link'
import { btnSecondarySm } from '@/frontend/ui'
import { KpiIcon, type KpiIconKey } from '@/frontend/kpi-icons'
import { SceneBg } from '@/frontend/scene-bg'

const NAV: { href: string; label: string; icon: KpiIconKey }[] = [
  { href: '/admin', label: 'Overview', icon: 'building' },
  { href: '/admin/organizations', label: 'Organisations', icon: 'building' },
  { href: '/admin/users', label: 'Users', icon: 'users' },
  { href: '/admin/jobs', label: 'Jobs', icon: 'assets' },
  { href: '/admin/payments', label: 'Payments', icon: 'billing' },
  { href: '/admin/audit', label: 'Audit', icon: 'key' },
  { href: '/admin/health', label: 'Health', icon: 'check' },
]

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <div className="nx-atmosphere min-h-screen text-ink">
      <SceneBg />
      <header className="sticky top-0 z-20 border-b border-line bg-[color-mix(in_srgb,var(--nx-surface-raised)_90%,transparent)] backdrop-blur-xl">
        <div className="mx-auto flex w-full max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <Link href="/admin" className="flex items-center gap-2.5">
              <span className="nx-brand-mark" aria-hidden>
                N
              </span>
              <span className="min-w-0">
                <span className="block font-display text-lg font-bold tracking-tight">Nunexa Admin</span>
                <span className="hidden nx-type-micro text-brand-teal sm:block">
                  Platform control
                </span>
              </span>
            </Link>
            <span className="rounded-full bg-nx-primary px-2.5 py-0.5 nx-type-micro text-white">
              Platform
            </span>
          </div>
          <nav className="flex flex-wrap items-center gap-1.5 text-sm">
            {NAV.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="nx-btn nx-btn-sm nx-btn-ghost !min-h-9 inline-flex items-center gap-1.5"
              >
                <KpiIcon icon={item.icon} size={26} className="nx-chip-ico" />
                {item.label}
              </Link>
            ))}
            <Link href="/" className={btnSecondarySm}>
              ← Workspace
            </Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6">{children}</main>
    </div>
  )
}
