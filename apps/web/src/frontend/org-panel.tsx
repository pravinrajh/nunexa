'use client'

import { useCallback, useEffect, useState } from 'react'
import {
  ConfirmDialog,
  EmptyState,
  SectionCard,
  StatusBadge,
  btnPrimary,
  btnSecondary,
  focusRing,
  inputClass,
} from './ui'

type Member = {
  id: string
  user_id: string
  email: string
  name: string | null
  role: string
  created_at: string
}

type Invite = {
  id: string
  email: string
  role: string
  status: string
  expires_at: string
  created_at: string
}

type Membership = {
  organization_id: string
  organization_name: string
  role: string
}

type AuditEvent = {
  id: string
  action: string
  actor_type: string
  resource_type: string | null
  resource_id: string | null
  timestamp: string
}

export function OrgPanel({ canManage }: { canManage: boolean }) {
  const [members, setMembers] = useState<Member[]>([])
  const [invites, setInvites] = useState<Invite[]>([])
  const [memberships, setMemberships] = useState<Membership[]>([])
  const [activeOrg, setActiveOrg] = useState<string | null>(null)
  const [retention, setRetention] = useState<number>(90)
  const [orgName, setOrgName] = useState('')
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole] = useState('member')
  const [inviteToken, setInviteToken] = useState<string | null>(null)
  const [audit, setAudit] = useState<AuditEvent[]>([])
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [roleTarget, setRoleTarget] = useState<Member | null>(null)
  const [roleNext, setRoleNext] = useState('member')

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [s, m, i, sw, a] = await Promise.all([
        fetch('/api/org/settings'),
        fetch('/api/org/members'),
        fetch('/api/org/invites'),
        fetch('/api/org/switch'),
        fetch('/api/org/audit?limit=30'),
      ])
      if (s.ok) {
        const d = await s.json()
        setOrgName(d.name || '')
        setRetention(d.retention_days ?? 90)
      }
      if (m.ok) {
        const d = await m.json()
        setMembers(d.members ?? [])
      } else if (m.status === 403) {
        setError('You do not have permission to view members.')
      }
      if (i.ok) {
        const d = await i.json()
        setInvites(d.invites ?? [])
      }
      if (sw.ok) {
        const d = await sw.json()
        setMemberships(d.memberships ?? [])
        setActiveOrg(d.active_organization_id ?? null)
      }
      if (a.ok) {
        const d = await a.json()
        setAudit(d.events ?? [])
      }
    } catch {
      setError('Could not load organisation data.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function saveRetention() {
    if (!canManage) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/org/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ retention_days: retention }),
      })
      const d = await res.json()
      if (!res.ok) {
        setError(d?.error?.message ?? 'Could not save retention')
        return
      }
      setNotice(`Retention set to ${d.retention_days} days.`)
      void load()
    } finally {
      setBusy(false)
    }
  }

  async function sendInvite() {
    if (!canManage) return
    setBusy(true)
    setError(null)
    setInviteToken(null)
    try {
      const res = await fetch('/api/org/invites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: inviteEmail.trim(), role: inviteRole }),
      })
      const d = await res.json()
      if (!res.ok) {
        setError(d?.error?.message ?? 'Invite failed')
        return
      }
      setInviteToken(d.invite?.token ?? null)
      setNotice(
        d.warning ||
          'Invite created. Copy the token — email delivery is not configured yet; share it securely.',
      )
      setInviteEmail('')
      void load()
    } finally {
      setBusy(false)
    }
  }

  async function switchOrg(organizationId: string) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/org/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ organization_id: organizationId }),
      })
      const d = await res.json()
      if (!res.ok) {
        setError(d?.error?.message ?? 'Could not switch organisation')
        return
      }
      window.location.reload()
    } finally {
      setBusy(false)
    }
  }

  async function applyRoleChange() {
    if (!roleTarget || !canManage) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/org/members', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: roleTarget.user_id, role: roleNext }),
      })
      const d = await res.json()
      if (!res.ok) {
        setError(d?.error?.message ?? 'Could not update role')
        return
      }
      setRoleTarget(null)
      setNotice('Member role updated.')
      void load()
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return <p className="text-sm text-ink-muted">Loading organisation…</p>
  }

  return (
    <div className="space-y-5">
      {error && <p className="text-sm text-[var(--nx-danger)]">{error}</p>}
      {notice && <p className="text-sm text-brand-teal">{notice}</p>}

      {memberships.length > 1 && (
        <SectionCard eyebrow="Organisations" title="Switch workspace">
          <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line">
            {memberships.map((m) => (
              <li key={m.organization_id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <span>
                  <span className="font-semibold">{m.organization_name}</span>
                  <span className="ml-2 text-ink-muted">· {m.role}</span>
                  {activeOrg === m.organization_id && (
                    <StatusBadge status="active" tone="ok" />
                  )}
                </span>
                {activeOrg !== m.organization_id && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void switchOrg(m.organization_id)}
                    className={btnSecondary}
                  >
                    Switch
                  </button>
                )}
              </li>
            ))}
          </ul>
        </SectionCard>
      )}

      <SectionCard eyebrow="Organisation" title={orgName || 'Settings'}>
        <div className="flex flex-wrap items-end gap-3">
          <label className="block text-sm">
            <span className="text-ink-muted">Retention (days)</span>
            <input
              type="number"
              min={1}
              max={3650}
              value={retention}
              disabled={!canManage || busy}
              onChange={(e) => setRetention(Number(e.target.value) || 90)}
              className={`${inputClass} mt-1 w-32`}
            />
          </label>
          {canManage && (
            <button type="button" disabled={busy} onClick={() => void saveRetention()} className={btnPrimary}>
              Save retention
            </button>
          )}
        </div>
        <p className="mt-2 text-xs text-ink-muted">
          Extracted payloads older than this window can be purged by ops retention. Originals follow forget / retention policy.
        </p>
      </SectionCard>

      <SectionCard eyebrow="Team" title="Members">
        {members.length === 0 ? (
          <EmptyState title="No members listed" body="You may lack permission, or the organisation has no members yet." icon="users" />
        ) : (
          <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line">
            {members.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                <div>
                  <div className="font-semibold">{m.name || m.email}</div>
                  <div className="text-xs text-ink-muted">
                    {m.email} · {m.role}
                  </div>
                </div>
                {canManage && m.role !== 'admin' && (
                  <button
                    type="button"
                    className={btnSecondary}
                    onClick={() => {
                      setRoleTarget(m)
                      setRoleNext(m.role === 'viewer' ? 'member' : 'viewer')
                    }}
                  >
                    Change role
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      {canManage && (
        <SectionCard eyebrow="Invites" title="Invite a teammate">
          <div className="flex flex-wrap gap-2">
            <input
              type="email"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="email@company.com"
              className={`${inputClass} min-w-0 flex-1 basis-56`}
            />
            <select
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value)}
              className={inputClass}
            >
              <option value="member">member</option>
              <option value="viewer">viewer</option>
              <option value="api">api</option>
            </select>
            <button type="button" disabled={busy || !inviteEmail.trim()} onClick={() => void sendInvite()} className={btnPrimary}>
              Create invite
            </button>
          </div>
          {inviteToken && (
            <div className="mt-3 space-y-2 break-all rounded-xl border border-amber-200 bg-[var(--nx-warn-bg)] px-3 py-2 text-xs text-[var(--nx-warn)]">
              <p>
                One-time token: <code>{inviteToken}</code>
              </p>
              <p>
                Accept link:{' '}
                <a
                  className="underline"
                  href={`/invite?token=${encodeURIComponent(inviteToken)}`}
                >
                  /invite?token=…
                </a>
                . Share securely — email delivery is not configured yet.
              </p>
            </div>
          )}
          {invites.length > 0 && (
            <ul className="mt-4 divide-y divide-line overflow-hidden rounded-2xl border border-line">
              {invites.map((inv) => (
                <li key={inv.id} className="flex flex-wrap justify-between gap-2 px-4 py-2 text-sm">
                  <span>
                    {inv.email} · {inv.role}
                  </span>
                  <StatusBadge status={inv.status} tone={inv.status === 'pending' ? 'warn' : 'neutral'} />
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      )}

      <SectionCard eyebrow="Activity" title="Recent audit events">
        {audit.length === 0 ? (
          <p className="text-sm text-ink-muted">No audit events yet.</p>
        ) : (
          <ul className="max-h-72 space-y-2 overflow-auto text-sm">
            {audit.map((e) => (
              <li key={e.id} className="rounded-xl border border-line px-3 py-2">
                <span className="font-medium">{e.action}</span>
                <span className="ml-2 text-xs text-ink-muted">
                  {e.resource_type || '—'} {e.resource_id ? `· ${e.resource_id.slice(0, 8)}…` : ''} ·{' '}
                  {new Date(e.timestamp).toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <ConfirmDialog
        open={Boolean(roleTarget)}
        title="Change member role"
        body={
          roleTarget
            ? `Set ${roleTarget.email} to role “${roleNext}”? Admins cannot be demoted from this panel if they are the sole admin.`
            : ''
        }
        confirmLabel="Update role"
        busy={busy}
        onConfirm={() => void applyRoleChange()}
        onCancel={() => setRoleTarget(null)}
      />
    </div>
  )
}
