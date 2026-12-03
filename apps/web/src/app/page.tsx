'use client'

import { FormEvent, useEffect, useId, useRef, useState } from 'react'
import { signIn, signOut, useSession } from 'next-auth/react'
import { ExtractPanel } from '@/frontend/extract-panel'
import { TemplatesPanel } from '@/frontend/templates-panel'
import { SettingsPanel } from '@/frontend/settings-panel'
import { DocumentMemoryPanel } from '@/frontend/document-memory-panel'
import { OrgPanel } from '@/frontend/org-panel'
import { WorkflowsPanel } from '@/frontend/workflows-panel'
import { ReviewPanel } from '@/frontend/review-panel'
import { WorkspaceOverview } from '@/frontend/workspace-overview'
import {
  btnPrimary,
  btnPrimarySm,
  btnSecondary,
  btnSecondarySm,
  focusRing,
  inputClass,
  Skeleton,
} from '@/frontend/ui'
import { SlidingChipRow } from '@/frontend/sliding-chip-row'
import { CoachPulse, FeatureTour, useCoach } from '@/frontend/coach'
import { KpiIcon, type KpiIconKey } from '@/frontend/kpi-icons'
import { SceneBg } from '@/frontend/scene-bg'

type Surface = 'studio' | 'documents' | 'review' | 'business'
type BusinessTab =
  | 'overview'
  | 'schemas'
  | 'memory'
  | 'workflows'
  | 'team'
  | 'keys'
  | 'billing'
  | 'usage'
  | 'docs'

const SURFACES: Surface[] = ['studio', 'documents', 'review', 'business']

const BUSINESS_TABS: Array<{ id: BusinessTab; label: string; short?: string; icon: KpiIconKey }> = [
  { id: 'overview', label: 'Overview', icon: 'building' },
  { id: 'schemas', label: 'Schemas', icon: 'box' },
  { id: 'memory', label: 'Memory', icon: 'memory' },
  { id: 'workflows', label: 'Workflows', short: 'Flows', icon: 'workflow' },
  { id: 'team', label: 'Team & org', short: 'Team', icon: 'users' },
  { id: 'keys', label: 'Developer', short: 'Dev', icon: 'key' },
  { id: 'billing', label: 'Billing', icon: 'billing' },
  { id: 'usage', label: 'Usage', icon: 'clock' },
  { id: 'docs', label: 'API docs', short: 'Docs', icon: 'docs' },
]

const SURFACE_ICONS: Record<Surface, KpiIconKey> = {
  studio: 'studio',
  documents: 'assets',
  review: 'review',
  business: 'building',
}

function parseHash(): { surface: Surface; businessTab: BusinessTab } {
  if (typeof window === 'undefined') return { surface: 'studio', businessTab: 'overview' }
  const raw = window.location.hash.replace(/^#/, '')
  if (!raw) return { surface: 'studio', businessTab: 'overview' }
  const [surfaceRaw, tabRaw] = raw.split('/')
  const surface = (SURFACES.includes(surfaceRaw as Surface) ? surfaceRaw : 'studio') as Surface
  const businessTab = (BUSINESS_TABS.some((t) => t.id === tabRaw) ? tabRaw : 'overview') as BusinessTab
  return { surface, businessTab }
}

export default function Home() {
  const { data: session, status } = useSession()
  const [surface, setSurface] = useState<Surface>('studio')
  const [businessTab, setBusinessTab] = useState<BusinessTab>('overview')
  const [authOpen, setAuthOpen] = useState(false)
  const [onboardingDismissed, setOnboardingDismissed] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [reviewJobId, setReviewJobId] = useState<string | null>(null)
  const [isPlatformAdmin, setIsPlatformAdmin] = useState(false)
  const [tourOpen, setTourOpen] = useState(false)
  const coach = useCoach()

  useEffect(() => {
    const initial = parseHash()
    setSurface(initial.surface)
    setBusinessTab(initial.businessTab)
    const onHash = () => {
      const next = parseHash()
      setSurface(next.surface)
      setBusinessTab(next.businessTab)
      setMenuOpen(false)
    }
    window.addEventListener('hashchange', onHash)
    try {
      setOnboardingDismissed(localStorage.getItem('nunexa_onboarding_dismissed') === '1')
    } catch {
      /* ignore */
    }
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    if (!coach.ready) return
    if (!coach.flags.tourDone) setTourOpen(true)
  }, [coach.ready, coach.flags.tourDone])

  useEffect(() => {
    if (!session?.user?.email) {
      setIsPlatformAdmin(false)
      return
    }
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch('/api/platform/me')
        if (!res.ok || cancelled) return
        const data = await res.json()
        if (!cancelled) setIsPlatformAdmin(Boolean(data.is_platform_admin))
      } catch {
        if (!cancelled) setIsPlatformAdmin(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [session?.user?.email])

  function go(next: Surface, tab?: BusinessTab) {
    setSurface(next)
    setMenuOpen(false)
    if (next === 'business') {
      const t = tab ?? businessTab
      setBusinessTab(t)
      window.location.hash = `business/${t}`
    } else {
      window.location.hash = next
    }
  }

  if (status === 'loading') {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-paper text-ink">
        <Skeleton className="h-8 w-40" />
        <p className="text-sm tracking-wide text-ink-muted" role="status">
          Opening Nunexa…
        </p>
      </div>
    )
  }

  const signedIn = Boolean(session)
  const sessionKey = session?.user?.id ?? 'guest'
  const orgLabel = session?.user?.organizationName

  return (
    <div className="nx-atmosphere min-h-screen text-ink">
      <SceneBg />
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-raised focus:px-3 focus:py-2 focus:shadow-modal"
      >
        Skip to content
      </a>
      <header className="sticky top-0 z-20 border-b border-line bg-[color-mix(in_srgb,var(--nx-surface-raised)_88%,transparent)] backdrop-blur-xl">
        <div className="nx-shell flex items-center justify-between gap-2 py-3 sm:gap-3 sm:py-3.5">
          <button
            type="button"
            onClick={() => go('studio')}
            className={`flex min-w-0 items-center gap-2 rounded-xl text-left sm:gap-3 ${focusRing}`}
          >
            <span className="nx-brand-mark" aria-hidden>
              N
            </span>
            <span className="min-w-0">
              <span className="block truncate font-display text-lg font-bold leading-none tracking-tight sm:text-xl">
                Nunexa
              </span>
              <span className="mt-1 hidden nx-type-micro text-ink-muted sm:block">
                Document intelligence
              </span>
            </span>
          </button>

          <nav className="nx-nav-pill hidden md:block" aria-label="Primary">
            <SlidingChipRow
              activeKey={surface}
              className="flex items-center gap-1"
              pillClassName="shadow-soft"
            >
              <NavButton chip="studio" icon="studio" active={surface === 'studio'} onClick={() => go('studio')}>
                Studio
              </NavButton>
              <CoachPulse
                active={coach.flags.seenSuccess && surface !== 'documents' && !coach.isDismissed('nav-docs')}
              >
                <NavButton
                  chip="documents"
                  icon="assets"
                  active={surface === 'documents'}
                  onClick={() => {
                    coach.dismiss('nav-docs')
                    go('documents')
                  }}
                >
                  Documents
                </NavButton>
              </CoachPulse>
              <NavButton chip="review" icon="review" active={surface === 'review'} onClick={() => go('review')}>
                Review
              </NavButton>
              <CoachPulse
                active={coach.flags.seenSuccess && surface !== 'business' && !coach.isDismissed('nav-ws')}
              >
                <NavButton
                  chip="business"
                  icon="building"
                  active={surface === 'business'}
                  onClick={() => {
                    coach.dismiss('nav-ws')
                    go('business')
                  }}
                >
                  Workspace
                </NavButton>
              </CoachPulse>
            </SlidingChipRow>
          </nav>

          <div className="flex shrink-0 items-center gap-1.5 text-sm sm:gap-2">
            <button
              type="button"
              className={`md:hidden ${btnSecondarySm}`}
              aria-expanded={menuOpen}
              aria-controls="mobile-nav"
              onClick={() => setMenuOpen((v) => !v)}
            >
              Menu
            </button>
            {signedIn ? (
              <>
                <span className="hidden max-w-[180px] truncate text-sm text-ink-muted lg:inline">
                  {orgLabel ? `${orgLabel} · ` : ''}
                  {session?.user?.email}
                </span>
                {isPlatformAdmin && (
                  <a href="/admin" className={btnSecondarySm}>
                    Admin
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => signOut({ callbackUrl: '/' })}
                  className={btnSecondarySm}
                >
                  Sign out
                </button>
              </>
            ) : (
              <button type="button" onClick={() => setAuthOpen(true)} className={btnPrimarySm}>
                Sign in
              </button>
            )}
          </div>
        </div>

        {menuOpen && (
          <div
            id="mobile-nav"
            className="border-t border-line bg-card px-4 py-3 md:hidden"
            role="navigation"
            aria-label="Primary mobile"
          >
            <div className="flex flex-col gap-1">
              {(
                [
                  ['studio', 'Studio'],
                  ['documents', 'Documents'],
                  ['review', 'Review'],
                  ['business', 'Workspace'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-current={surface === id ? 'page' : undefined}
                  onClick={() => go(id)}
                  className={`inline-flex items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm ${focusRing} ${
                    surface === id ? 'bg-ink text-paper' : 'text-ink hover:bg-paper'
                  }`}
                >
                  <KpiIcon icon={SURFACE_ICONS[id]} size={30} className="nx-chip-ico nx-chip-ico-lg" />
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}
      </header>

      <main
        id="main"
        className={`nx-shell nx-surface-enter ${
          surface === 'studio' ? 'nx-studio-viewport py-2 sm:py-3' : 'py-5 sm:py-8'
        }`}
      >
        {surface === 'studio' && (
          <>
            <StudioHero signedIn={signedIn} onSignIn={() => setAuthOpen(true)} compact />
            {signedIn && !onboardingDismissed && (
              <OnboardingTips
                compact
                onDismiss={() => {
                  setOnboardingDismissed(true)
                  try {
                    localStorage.setItem('nunexa_onboarding_dismissed', '1')
                  } catch {
                    /* ignore */
                  }
                }}
                onOpenBusiness={() => go('business', 'schemas')}
              />
            )}
            <ExtractPanel
              key={`studio-${sessionKey}`}
              view="studio"
              onOpenDocuments={() => go('documents')}
            />
          </>
        )}
        {surface === 'documents' &&
          (signedIn ? (
            <ExtractPanel
              key={`library-${sessionKey}-${reviewJobId || 'none'}`}
              view="library"
              openJobId={reviewJobId}
              onOpenDocuments={() => go('documents')}
            />
          ) : (
            <Gate
              title="Your extracted documents live here."
              body="Guest tries are not kept on an account. Sign in to browse, review, export, or forget documents."
              onSignIn={() => setAuthOpen(true)}
            />
          ))}
        {surface === 'review' &&
          (signedIn ? (
            <ReviewPanel
              onOpenJob={(id) => {
                setReviewJobId(id)
                go('documents')
              }}
            />
          ) : (
            <Gate
              title="Review Center"
              body="Sign in to triage awaiting fields, low-confidence extracts, and failures."
              onSignIn={() => setAuthOpen(true)}
            />
          ))}
        {surface === 'business' &&
          (signedIn ? (
            <BusinessDesk
              email={session?.user?.email}
              orgName={orgLabel}
              role={session?.user?.role}
              tab={businessTab}
              onTab={(t) => go('business', t)}
              onOpenReview={() => go('review')}
              onOpenStudio={() => go('studio')}
              onOpenDocuments={() => go('documents')}
            />
          ) : (
            <Gate
              title="Connect Nunexa to your own system."
              body="Schemas, team, API keys, billing, and usage need a signed-in organisation."
              onSignIn={() => setAuthOpen(true)}
            />
          ))}
      </main>

      {authOpen && <AuthDialog onClose={() => setAuthOpen(false)} />}

      <FeatureTour
        open={tourOpen}
        onClose={() => {
          setTourOpen(false)
          coach.finishTour()
        }}
        onGoStudio={() => {
          setTourOpen(false)
          coach.finishTour()
          go('studio')
        }}
        onGoDocuments={() => {
          setTourOpen(false)
          coach.finishTour()
          go('documents')
        }}
        onGoWorkspace={() => {
          setTourOpen(false)
          coach.finishTour()
          go('business')
        }}
      />
    </div>
  )
}

function OnboardingTips({
  onDismiss,
  onOpenBusiness,
  compact = false,
}: {
  onDismiss: () => void
  onOpenBusiness: () => void
  compact?: boolean
}) {
  if (compact) {
    return (
      <section className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-card px-3 py-2 text-xs text-ink-secondary shadow-soft">
        <p>
          Drop a file → tick fields → download.{' '}
          <button type="button" onClick={onOpenBusiness} className={`font-semibold text-brand-blue underline ${focusRing}`}>
            Publish a schema
          </button>{' '}
          when you are ready for repeat work.
        </p>
        <button type="button" onClick={onDismiss} className={btnGhostCompact}>
          Got it
        </button>
      </section>
    )
  }
  return (
    <section className="nx-panel mb-5 px-5 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="nx-kicker nx-kicker-coral">Nunexa will nudge you</p>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-ink-secondary">
            <li>Drop a file in Studio — watch the arrows and follow the coach bubble.</li>
            <li>Tick fields, hit Extract, then celebrate the details and download.</li>
            <li>
              When you are ready for repeat work,{' '}
              <button type="button" onClick={onOpenBusiness} className={`underline decoration-gold ${focusRing}`}>
                publish a schema
              </button>{' '}
              in Workspace.
            </li>
          </ol>
        </div>
        <button type="button" onClick={onDismiss} className={btnGhostCompact}>
          Dismiss
        </button>
      </div>
    </section>
  )
}

const btnGhostCompact = `nx-btn nx-btn-sm nx-btn-ghost`

function StudioHero({
  signedIn,
  onSignIn,
  compact = false,
}: {
  signedIn: boolean
  onSignIn: () => void
  compact?: boolean
}) {
  if (compact) {
    return (
      <section className="nx-studio-tagline mb-2 text-center">
        <p className="nx-tagline-core">For people, not dashboards</p>
        <p className="mt-1 text-xs text-ink-secondary sm:text-sm">
          Drop a document. Keep the fields.
          {!signedIn ? (
            <>
              {' '}
              · One free try ·{' '}
              <button
                type="button"
                onClick={onSignIn}
                className={`font-semibold text-brand-blue underline decoration-brand-blue/35 underline-offset-2 ${focusRing}`}
              >
                Create an account
              </button>
            </>
          ) : null}
        </p>
      </section>
    )
  }
  return (
    <section className="mb-5 text-center sm:mb-7">
      <p className="nx-kicker justify-center">For people, not dashboards</p>
      <h1 className="mx-auto mt-2 max-w-3xl font-display text-[1.75rem] font-bold leading-[1.12] tracking-[-0.03em] text-ink sm:mt-3 sm:text-4xl lg:text-5xl">
        Drop a document. Keep the fields.
      </h1>
      <span className="nx-hero-mark" aria-hidden />
      <p className="mx-auto mt-3 max-w-xl px-1 text-sm leading-relaxed text-ink-secondary sm:mt-4 sm:text-[15px]">
        GST invoices, receipts, purchase orders, and KYC pages. Nunexa reads the file, you tick the
        fields, then you download Excel, CSV, or Word.
      </p>
      {!signedIn && (
        <p className="mt-3 text-sm text-ink-muted">
          One free try as a guest.{' '}
          <button
            type="button"
            onClick={onSignIn}
            className={`font-semibold text-brand-blue underline decoration-brand-blue/35 underline-offset-4 ${focusRing}`}
          >
            Create an account
          </button>{' '}
          for seven free extracts and a document shelf.
        </p>
      )}
    </section>
  )
}

function BusinessDesk({
  email,
  orgName,
  role,
  tab,
  onTab,
  onOpenReview,
  onOpenStudio,
  onOpenDocuments,
}: {
  email?: string | null
  orgName?: string | null
  role?: string | null
  tab: BusinessTab
  onTab: (t: BusinessTab) => void
  onOpenReview: () => void
  onOpenStudio: () => void
  onOpenDocuments: () => void
}) {
  return (
    <div className="space-y-6">
      {tab !== 'overview' && (
        <header className="max-w-3xl">
          <p className="nx-kicker">Workspace</p>
          <h1 className="mt-1 font-display text-3xl font-bold tracking-tight sm:text-4xl">
            {orgName || 'Organisation'}
          </h1>
          <p className="mt-2 text-sm text-ink-secondary">
            Signed in{role ? ` as ${role}` : ''}
            {email ? ` · ${email}` : ''}. Publish schemas, manage access, and connect your systems.
          </p>
        </header>
      )}

      <div
        role="tablist"
        aria-label="Workspace sections"
        className="sticky top-[57px] z-10 -mx-4 border-b border-line bg-paper/90 px-4 py-2 backdrop-blur-md sm:mx-0 sm:rounded-2xl sm:border sm:bg-white/80 sm:px-1.5 sm:py-1.5"
      >
        <SlidingChipRow
          activeKey={tab}
          scroll
          className="flex gap-1"
          trackClassName="gap-1"
          pillClassName="shadow-soft"
        >
          {BUSINESS_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              data-chip={t.id}
              aria-selected={tab === t.id}
              aria-pressed={tab === t.id}
              onClick={() => onTab(t.id)}
              className={`nx-chip relative z-[1] inline-flex shrink-0 items-center gap-1.5 px-3 py-2 text-sm sm:px-3.5 ${focusRing} ${
                tab === t.id ? 'is-active' : 'text-ink-muted hover:text-ink'
              }`}
            >
              <KpiIcon icon={t.icon} size={28} className="nx-chip-ico" />
              <span className="sm:hidden">{t.short || t.label}</span>
              <span className="hidden sm:inline">{t.label}</span>
            </button>
          ))}
        </SlidingChipRow>
      </div>

      <div role="tabpanel">
        {tab === 'overview' && (
          <WorkspaceOverview
            orgName={orgName}
            onNavigate={(t) => onTab(t as BusinessTab)}
            onOpenReview={onOpenReview}
            onOpenStudio={onOpenStudio}
            onOpenDocuments={onOpenDocuments}
          />
        )}
        {tab === 'schemas' && (
          <TemplatesPanel canManage={role === 'admin' || role === 'owner'} />
        )}
        {tab === 'memory' && (
          <DocumentMemoryPanel canManage={role === 'admin' || role === 'owner'} />
        )}
        {tab === 'workflows' && <WorkflowsPanel />}
        {tab === 'team' && <OrgPanel canManage={role === 'admin' || role === 'owner'} />}
        {tab === 'keys' && <SettingsPanel email={email} mode="keys" />}
        {tab === 'billing' && <SettingsPanel email={email} mode="billing" />}
        {tab === 'usage' && <SettingsPanel email={email} mode="usage" />}
        {tab === 'docs' && <SettingsPanel email={email} mode="docs" />}
      </div>
    </div>
  )
}

function Gate({
  title,
  body,
  onSignIn,
}: {
  title: string
  body: string
  onSignIn: () => void
}) {
  return (
    <section className="mx-auto max-w-xl rounded-2xl border border-line bg-card px-8 py-12 text-center shadow-soft">
      <div className="nx-empty-ico mx-auto mb-4" aria-hidden>
        <KpiIcon icon="key" size={64} />
      </div>
      <h1 className="font-display text-3xl tracking-tight sm:text-4xl">{title}</h1>
      <p className="mt-4 text-sm leading-relaxed text-ink-secondary">{body}</p>
      <button type="button" onClick={onSignIn} className={`mt-6 ${btnPrimary}`}>
        Sign in to continue
      </button>
    </section>
  )
}

function NavButton({
  chip,
  icon,
  active,
  onClick,
  children,
}: {
  chip: string
  icon: KpiIconKey
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      data-chip={chip}
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      aria-pressed={active}
      className={`nx-chip relative z-[1] inline-flex items-center gap-1.5 px-3.5 py-1.5 text-sm sm:px-4 ${focusRing} ${
        active ? 'is-active' : 'text-ink-muted hover:text-ink'
      }`}
    >
      <KpiIcon icon={icon} size={32} className="nx-chip-ico nx-chip-ico-lg" />
      {children}
    </button>
  )
}

function AuthDialog({ onClose }: { onClose: () => void }) {
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const firstFieldRef = useRef<HTMLInputElement>(null)
  const [mode, setMode] = useState<'signin' | 'signup'>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [orgName, setOrgName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null
    firstFieldRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key !== 'Tab' || !panelRef.current) return
      const focusable = panelRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      )
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      prev?.focus?.()
    }
  }, [onClose, mode])

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setBusy(true)
    try {
      if (mode === 'signup') {
        const res = await fetch('/api/auth/signup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, name, orgName: orgName || undefined }),
        })
        const data = await res.json()
        if (!res.ok) {
          setError(data?.error?.message ?? 'Signup failed')
          return
        }
      }

      const result = await signIn('credentials', {
        email,
        password,
        redirect: false,
      })
      if (result?.error) {
        setError(mode === 'signup' ? 'Account created but sign-in failed' : 'Invalid email or password')
        return
      }
      onClose()
    } catch {
      setError('Unable to complete sign-in. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="nx-overlay fixed inset-0 z-40 flex items-end justify-center bg-ink/45 px-3 py-3 sm:items-center sm:px-4"
      onClick={onClose}
      role="presentation"
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="nx-surface-enter max-h-[min(92vh,44rem)] w-full max-w-md overflow-y-auto rounded-2xl border border-line bg-raised p-5 shadow-modal sm:p-7"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id={titleId} className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
              {mode === 'signup' ? 'Open an account' : 'Welcome back'}
            </h2>
            <p className="mt-1 text-sm text-ink-muted">Same login for the studio and the business desk.</p>
          </div>
          <button type="button" onClick={onClose} className={btnGhostCompact}>
            Close
          </button>
        </div>
        <SlidingChipRow
          activeKey={mode}
          className="mb-4 inline-flex gap-1 rounded-2xl border border-line bg-paper p-0.5 text-sm"
          pillClassName="shadow-soft"
          role="tablist"
          aria-label="Auth mode"
        >
          <button
            type="button"
            role="tab"
            data-chip="signin"
            aria-selected={mode === 'signin'}
            className={`nx-chip px-3 py-1.5 ${focusRing} ${mode === 'signin' ? 'is-active' : ''}`}
            aria-pressed={mode === 'signin'}
            onClick={() => setMode('signin')}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            data-chip="signup"
            aria-selected={mode === 'signup'}
            className={`nx-chip px-3 py-1.5 ${focusRing} ${mode === 'signup' ? 'is-active' : ''}`}
            aria-pressed={mode === 'signup'}
            onClick={() => setMode('signup')}
          >
            Sign up
          </button>
        </SlidingChipRow>
        <form onSubmit={onSubmit} className="space-y-3">
          {mode === 'signup' && (
            <>
              <Field
                label="Name"
                value={name}
                onChange={setName}
                placeholder="Your name"
                inputRef={firstFieldRef}
              />
              <Field
                label="Company"
                value={orgName}
                onChange={setOrgName}
                placeholder="Optional — used on the business desk"
              />
            </>
          )}
          <Field
            label="Email"
            type="email"
            value={email}
            onChange={setEmail}
            placeholder="you@company.com"
            required
            inputRef={mode === 'signin' ? firstFieldRef : undefined}
          />
          <Field
            label="Password"
            type="password"
            value={password}
            onChange={setPassword}
            placeholder={mode === 'signup' ? 'At least 8 characters' : 'Password'}
            required
          />
          {error && (
            <p className="text-sm text-[var(--nx-danger)]" role="alert">
              {error}
            </p>
          )}
          <button type="submit" disabled={busy} className={`w-full ${btnPrimary}`}>
            {busy ? 'Please wait…' : mode === 'signup' ? 'Create account' : 'Sign in'}
          </button>
        </form>
      </div>
    </div>
  )
}

function Field({
  label,
  value,
  onChange,
  type = 'text',
  placeholder,
  required,
  inputRef,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  type?: string
  placeholder?: string
  required?: boolean
  inputRef?: React.RefObject<HTMLInputElement | null>
}) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-ink-secondary">{label}</span>
      <input
        ref={inputRef}
        type={type}
        value={value}
        required={required}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className={inputClass}
      />
    </label>
  )
}
