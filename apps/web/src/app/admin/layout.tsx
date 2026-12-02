import type { ReactNode } from 'react'
import Link from 'next/link'

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <div className="nx-atmosphere min-h-screen text-ink">
      <header className="sticky top-0 z-20 border-b border-line bg-[color-mix(in_srgb,var(--nx-surface-raised)_90%,transparent)] backdrop-blur-xl">
        <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <Link href="/admin" className="flex items-center gap-2.5">
              <span className="nx-brand-mark" aria-hidden>
                N
              </span>
              <span className="min-w-0">
                <span className="block font-display text-lg font-bold tracking-tight">Nunexa Admin</span>
                <span className="hidden text-[10px] font-bold uppercase tracking-[0.16em] text-brand-blue sm:block">
                  Platform control
                </span>
              </span>
            </Link>
            <span className="rounded-full border border-transparent bg-nx-primary px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
              Platform
            </span>
          </div>
          <nav className="flex flex-wrap items-center gap-1 text-sm sm:gap-1.5">
            <Link href="/admin" className="rounded-full px-3 py-1.5 text-ink-secondary hover:bg-paper hover:text-ink">
              Overview
            </Link>
            <Link
              href="/admin/organizations"
              className="rounded-full px-3 py-1.5 text-ink-secondary hover:bg-paper hover:text-ink"
            >
              Organisations
            </Link>
            <Link
              href="/admin/users"
              className="rounded-full px-3 py-1.5 text-ink-secondary hover:bg-paper hover:text-ink"
            >
              Users
            </Link>
            <Link href="/admin/jobs" className="rounded-full px-3 py-1.5 text-ink-secondary hover:bg-paper hover:text-ink">
              Jobs
            </Link>
            <Link
              href="/admin/payments"
              className="rounded-full px-3 py-1.5 text-ink-secondary hover:bg-paper hover:text-ink"
            >
              Payments
            </Link>
            <Link
              href="/admin/audit"
              className="rounded-full px-3 py-1.5 text-ink-secondary hover:bg-paper hover:text-ink"
            >
              Audit
            </Link>
            <Link
              href="/admin/health"
              className="rounded-full px-3 py-1.5 text-ink-secondary hover:bg-paper hover:text-ink"
            >
              Health
            </Link>
            <Link
              href="/"
              className="rounded-full border border-line bg-white px-3 py-1.5 text-ink-secondary hover:border-brand-blue hover:text-brand-blue"
            >
              ← Workspace
            </Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6">{children}</main>
    </div>
  )
}
