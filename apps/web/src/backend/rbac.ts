/**
 * Phase 6 centralized capability checks.
 * Existing roles: admin | member | api | viewer
 * Signup "owner" maps to admin (first member); no separate owner role required.
 */

export type OrgRole = 'admin' | 'member' | 'api' | 'viewer'

export const ORG_ROLES: OrgRole[] = ['admin', 'member', 'api', 'viewer']

export function normalizeOrgRole(role: string | null | undefined): OrgRole {
  const r = (role || 'member').toLowerCase()
  if (r === 'owner') return 'admin' // product synonym
  if (r === 'developer') return 'api' // product synonym
  if (ORG_ROLES.includes(r as OrgRole)) return r as OrgRole
  return 'member'
}

export type Capability =
  | 'org.manage_members'
  | 'org.manage_settings'
  | 'org.manage_billing'
  | 'templates.write'
  | 'templates.read'
  | 'jobs.write'
  | 'jobs.read'
  | 'keys.manage'
  | 'webhooks.manage'
  | 'usage.read'
  | 'workflows.write'
  | 'workflows.read'
  | 'ops.read'

const ROLE_CAPS: Record<OrgRole, Set<Capability>> = {
  admin: new Set([
    'org.manage_members',
    'org.manage_settings',
    'org.manage_billing',
    'templates.write',
    'templates.read',
    'jobs.write',
    'jobs.read',
    'keys.manage',
    'webhooks.manage',
    'usage.read',
    'workflows.write',
    'workflows.read',
    'ops.read',
  ]),
  member: new Set([
    'templates.read',
    'jobs.write',
    'jobs.read',
    'usage.read',
    'workflows.write',
    'workflows.read',
  ]),
  api: new Set([
    'templates.read',
    'jobs.write',
    'jobs.read',
    'usage.read',
    'workflows.write',
    'workflows.read',
  ]),
  viewer: new Set(['templates.read', 'jobs.read', 'usage.read', 'workflows.read']),
}

export function roleHasCapability(role: string | null | undefined, cap: Capability): boolean {
  const normalized = normalizeOrgRole(role)
  return ROLE_CAPS[normalized].has(cap)
}

export function assertCapability(
  role: string | null | undefined,
  cap: Capability,
): { ok: true } | { ok: false; code: 'FORBIDDEN'; message: string } {
  if (roleHasCapability(role, cap)) return { ok: true }
  return {
    ok: false,
    code: 'FORBIDDEN',
    message: `Role '${normalizeOrgRole(role)}' lacks capability ${cap}`,
  }
}

/** Invitable roles — never allow elevating to admin via invite without admin actor (checked at API). */
export function isAssignableRole(role: string): boolean {
  return ORG_ROLES.includes(normalizeOrgRole(role))
}
