import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { assertCapability } from '@/backend/rbac'
import { requireSession } from '@/backend/session'

/** PATCH — unquarantine or soft-disable a Document Memory row (org admin). */
export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const requestId = getOrCreateRequestId(req)
  const session = await requireSession()
  if (!session?.user?.organizationId) {
    return apiErrorResponse({ code: 'UNAUTHORIZED', message: 'Sign in required', status: 401, requestId })
  }
  const cap = assertCapability(session.user.role, 'org.manage_settings')
  if (!cap.ok) {
    return apiErrorResponse({ code: cap.code, message: cap.message, status: 403, requestId })
  }

  const { id } = await ctx.params
  try {
    const body = (await req.json().catch(() => ({}))) as {
      action?: 'unquarantine' | 'disable' | 'enable'
    }
    const row = await db.documentMemory.findFirst({
      where: { id, organizationId: session.user.organizationId },
    })
    if (!row) {
      return apiErrorResponse({ code: 'NOT_FOUND', message: 'Memory record not found', status: 404, requestId })
    }

    let rulesJson = row.rulesJson
    let failCount = row.failCount
    const successCount = row.successCount

    if (body.action === 'unquarantine') {
      // Clear fail streak so worker will use rules again; keep learned rules.
      failCount = 0
    } else if (body.action === 'disable') {
      // Prefix metadata object while preserving array rules payloads.
      try {
        const parsed = JSON.parse(row.rulesJson || '[]') as unknown
        if (Array.isArray(parsed)) {
          rulesJson = JSON.stringify({ _disabled: true, rules: parsed })
        } else if (parsed && typeof parsed === 'object') {
          rulesJson = JSON.stringify({ ...(parsed as Record<string, unknown>), _disabled: true })
        } else {
          rulesJson = JSON.stringify({ _disabled: true })
        }
      } catch {
        rulesJson = JSON.stringify({ _disabled: true })
      }
    } else if (body.action === 'enable') {
      try {
        const parsed = JSON.parse(row.rulesJson || '{}') as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const obj = { ...(parsed as Record<string, unknown>) }
          delete obj._disabled
          rulesJson = JSON.stringify(Array.isArray(obj.rules) ? obj.rules : obj)
        }
      } catch {
        /* keep */
      }
    } else {
      return apiErrorResponse({
        code: 'VALIDATION_ERROR',
        message: 'action must be unquarantine | disable | enable',
        status: 400,
        requestId,
      })
    }

    const updated = await db.documentMemory.update({
      where: { id: row.id },
      data: { rulesJson, failCount, successCount },
    })

    await db.auditLog.create({
      data: {
        organizationId: session.user.organizationId,
        actorId: session.user.id,
        actorType: 'user',
        action: `memory.${body.action}`,
        resourceType: 'document_memory',
        resourceId: row.id,
        metadataJson: JSON.stringify({ fingerprint: row.fingerprint }),
      },
    })

    return withRequestIdHeader(
      NextResponse.json({
        ok: true,
        id: updated.id,
        action: body.action,
        fail_count: updated.failCount,
      }),
      requestId,
    )
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/document-memory/[id]',
      method: 'PATCH',
      organizationId: session.user.organizationId,
      userId: session.user.id,
      defaultMessage: 'Unable to update Document Memory',
    })
  }
}
