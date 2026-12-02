import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth, jsonError } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { assertCapability } from '@/backend/rbac'
import { clampRetentionDays, updateOrgRetentionDays } from '@/backend/retention'

export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, { anyOf: ['org:settings', 'usage:read'] })
  if ('error' in result) return withRequestIdHeader(result.error, requestId)

  try {
    const org = await db.organization.findUnique({ where: { id: result.auth.organizationId } })
    if (!org) return withRequestIdHeader(jsonError('NOT_FOUND', 'Organization not found', 404), requestId)
    return withRequestIdHeader(
      NextResponse.json({
        organization_id: org.id,
        name: org.name,
        status: org.status,
        retention_days: org.retentionDays,
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/org/settings',
      method: 'GET',
      organizationId: result.auth.organizationId,
      defaultMessage: 'Unable to load settings',
    })
  }
}

export async function PATCH(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'org:settings')
  if ('error' in result) return withRequestIdHeader(result.error, requestId)
  if (result.auth.kind === 'session') {
    const cap = assertCapability(result.auth.role, 'org.manage_settings')
    if (!cap.ok) return withRequestIdHeader(jsonError(cap.code, cap.message, 403), requestId)
  }

  try {
    const body = await req.json().catch(() => ({}))
    if (body.retention_days != null) {
      const days = clampRetentionDays(Number(body.retention_days))
      const org = await updateOrgRetentionDays(result.auth.organizationId, days)
      if (result.auth.kind === 'session') {
        await db.auditLog.create({
          data: {
            organizationId: result.auth.organizationId,
            actorId: result.auth.userId,
            actorType: 'user',
            action: 'org.retention_updated',
            resourceType: 'organization',
            resourceId: org.id,
            metadataJson: JSON.stringify({ retention_days: org.retentionDays }),
          },
        })
      }
      return withRequestIdHeader(
        NextResponse.json({
          organization_id: org.id,
          retention_days: org.retentionDays,
        }),
        requestId,
      )
    }
    return withRequestIdHeader(jsonError('VALIDATION', 'No supported settings fields provided', 400), requestId)
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/org/settings',
      method: 'PATCH',
      organizationId: result.auth.organizationId,
      defaultMessage: 'Unable to update settings',
    })
  }
}
