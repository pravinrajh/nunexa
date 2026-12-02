'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Menu, Settings2, Shield, X } from 'lucide-react'
import { btnGhost, btnPrimary, btnSecondary, focusRing } from './ui'
import { KpiIcon } from './kpi-icons'

export type NavId =
  | 'overview'
  | 'studio'
  | 'documents'
  | 'review'
  | 'schemas'
  | 'memory'
  | 'workflows'
  | 'keys'
  | 'billing'
  | 'usage'
  | 'docs'
  | 'team'

type NavItem = {
  id: NavId
  label: string
  icon: ReactNode
  guestAllowed?: boolean
}

type NavGroup = {
  label: string
  items: NavItem[]
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Work',
    items: [
      { id: 'overview', label: 'Overview', icon: <KpiIcon icon="building" size={34} className="nx-nav-sticker" /> },
      { id: 'studio', label: 'Studio', icon: <KpiIcon icon="studio" size={34} className="nx-nav-sticker" />, guestAllowed: true },
      { id: 'documents', label: 'Documents', icon: <KpiIcon icon="assets" size={34} className="nx-nav-sticker" /> },
      { id: 'review', label: 'Review', icon: <KpiIcon icon="review" size={34} className="nx-nav-sticker" /> },
    ],
  },
  {
    label: 'Intelligence',
    items: [
      { id: 'schemas', label: 'Schemas', icon: <KpiIcon icon="box" size={34} className="nx-nav-sticker" /> },
      { id: 'memory', label: 'Memory', icon: <KpiIcon icon="memory" size={34} className="nx-nav-sticker" /> },
      { id: 'workflows', label: 'Workflows', icon: <KpiIcon icon="workflow" size={34} className="nx-nav-sticker" /> },
    ],
  },
  {
    label: 'Developer',
    items: [
      { id: 'keys', label: 'API & webhooks', icon: <KpiIcon icon="key" size={34} className="nx-nav-sticker" /> },
      { id: 'docs', label: 'API docs', icon: <KpiIcon icon="docs" size={34} className="nx-nav-sticker" /> },
      { id: 'usage', label: 'Usage', icon: <KpiIcon icon="clock" size={34} className="nx-nav-sticker" /> },
      { id: 'billing', label: 'Billing', icon: <KpiIcon icon="billing" size={34} className="nx-nav-sticker" /> },
    ],
  },
  {
    label: 'Organisation',
    items: [{ id: 'team', label: 'Team & org', icon: <KpiIcon icon="users" size={34} className="nx-nav-sticker" /> }],
  },
]

export function AppShell({
  activeId,
  signedIn,
  orgLabel,
  email,
  isPlatformAdmin,
  pageTitle,
  pageSubtitle,
  breadcrumb,
  onNavigate,
  onSignIn,
  onSignOut,
  children,
}: {
  activeId: NavId
  signedIn: boolean
  orgLabel?: string | null
  email?: string | null
  isPlatformAdmin?: boolean
  pageTitle: string
  pageSubtitle?: string
  breadcrumb?: string[]
  onNavigate: (id: NavId) => void
  onSignIn: () => void
  onSignOut: () => void
  children: ReactNode
}) {
  const [collapsed, setCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)

  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem('nunexa_sidebar_collapsed') === '1')
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    setMobileOpen(false)
  }, [activeId])

  function toggleCollapsed() {
    setCollapsed((v) => {
      const next = !v
      try {
        localStorage.setItem('nunexa_sidebar_collapsed', next ? '1' : '0')
      } catch {
        /* ignore */
      }
      return next
    })
  }

  function handleNav(id: NavId) {
    if (!signedIn && id !== 'studio') {
      onSignIn()
      return
    }
    onNavigate(id)
  }

  const sidebarClass = [
    'nx-sidebar',
    collapsed ? 'is-collapsed' : '',
    mobileOpen ? 'is-open' : '',
  ]
    .filter(Boolean)
    .join(' ')

  const mainClass = ['nx-main', collapsed ? 'is-collapsed' : ''].filter(Boolean).join(' ')

  return (
    <div className="nx-app">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-raised focus:px-3 focus:py-2 focus:shadow-modal"
      >
        Skip to content
      </a>

      {mobileOpen && (
        <button
          type="button"
          aria-label="Close navigation"
          className="fixed inset-0 z-30 bg-ink/40 lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      <aside className={sidebarClass} aria-label="Primary">
        <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-3.5">
          <button
            type="button"
            onClick={() => handleNav(signedIn ? 'overview' : 'studio')}
            className={`flex min-w-0 items-center gap-2.5 rounded-md ${focusRing}`}
          >
            <span className="nx-brand-mark" aria-hidden>
              N
            </span>
            <span className="nx-sidebar-meta min-w-0">
              <span className="block truncate text-sm font-semibold tracking-tight">Nunexa</span>
              <span className="block truncate nx-type-caption text-white/50">Document intelligence</span>
            </span>
          </button>
          <button
            type="button"
            className={`hidden rounded-md p-1.5 text-white/60 hover:bg-white/10 hover:text-white lg:inline-flex ${focusRing}`}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={toggleCollapsed}
          >
            {collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
          </button>
          <button
            type="button"
            className={`inline-flex rounded-md p-1.5 text-white/60 hover:bg-white/10 lg:hidden ${focusRing}`}
            aria-label="Close menu"
            onClick={() => setMobileOpen(false)}
          >
            <X size={16} />
          </button>
        </div>

        <nav className="nx-sidebar-nav">
          {NAV_GROUPS.map((group) => (
            <div key={group.label}>
              <p className="nx-sidebar-group">{group.label}</p>
              {group.items.map((item) => {
                const active = activeId === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    title={item.label}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => handleNav(item.id)}
                    className={`nx-sidebar-item ${focusRing} ${active ? 'is-active' : ''}`}
                  >
                    {item.icon}
                    <span className="nx-sidebar-label truncate">{item.label}</span>
                  </button>
                )
              })}
            </div>
          ))}
        </nav>

        <div className="border-t border-white/10 p-3">
          {isPlatformAdmin && (
            <a
              href="/admin"
              className={`nx-sidebar-item mb-1 ${focusRing}`}
              title="Platform admin"
            >
              <Shield />
              <span className="nx-sidebar-label">Platform admin</span>
            </a>
          )}
          <div className="nx-sidebar-meta rounded-md bg-white/5 px-2.5 py-2">
            <p className="truncate text-xs font-medium text-white/90">
              {signedIn ? orgLabel || 'Organisation' : 'Guest'}
            </p>
            <p className="truncate text-xs text-white/45">
              {signedIn ? email || 'Signed in' : 'One free extract'}
            </p>
          </div>
        </div>
      </aside>

      <div className={mainClass}>
        <header className="nx-topbar">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              className={`${btnSecondary} !min-h-9 !px-2.5 lg:hidden`}
              aria-label="Open navigation"
              onClick={() => setMobileOpen(true)}
            >
              <Menu size={16} />
            </button>
            <div className="min-w-0">
              {breadcrumb && breadcrumb.length > 0 && (
                <div className="nx-breadcrumb">
                  {breadcrumb.map((crumb, i) => (
                    <span key={`${crumb}-${i}`} className="inline-flex items-center gap-1">
                      {i > 0 && <span aria-hidden>/</span>}
                      <span className={i === breadcrumb.length - 1 ? 'text-ink' : ''}>{crumb}</span>
                    </span>
                  ))}
                </div>
              )}
              <h1 className="truncate text-sm font-semibold tracking-tight text-ink sm:text-base">
                {pageTitle}
              </h1>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {signedIn ? (
              <>
                <span className="hidden max-w-[200px] truncate text-xs text-ink-muted xl:inline">
                  {email}
                </span>
                <button type="button" onClick={onSignOut} className={`${btnSecondary} !min-h-9 !text-xs`}>
                  Sign out
                </button>
              </>
            ) : (
              <button type="button" onClick={onSignIn} className={`${btnPrimary} !min-h-9 !text-xs`}>
                Sign in
              </button>
            )}
          </div>
        </header>

        <main id="main" className="nx-shell flex-1 py-5 sm:py-6">
          {pageSubtitle ? (
            <p className="nx-page-subtitle nx-surface-enter mb-5 -mt-1">{pageSubtitle}</p>
          ) : null}
          <div className="nx-surface-enter">{children}</div>
        </main>
      </div>
    </div>
  )
}

export function PageHeaderActions({ children }: { children: ReactNode }) {
  return <div className="mb-4 flex flex-wrap items-center justify-end gap-2">{children}</div>
}

export function IconButton({
  label,
  onClick,
  children,
}: {
  label: string
  onClick?: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`${btnGhost} !min-h-9 !px-2`}
    >
      {children}
    </button>
  )
}

export { Settings2 }
