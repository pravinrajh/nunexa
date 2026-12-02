import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth } from '@/backend/api-auth'
import { db } from '@/backend/db'
import {
  buildExportAttachmentHeader,
  normalizeExportFormat,
  toCsv,
  toDocxBuffer,
  toJson,
  toXlsxBuffer,
} from '@/backend/export'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'extract:read')
  if ('error' in result) return withRequestIdHeader(result.error, requestId)
  const { id } = await ctx.params
  const format = normalizeExportFormat(req.nextUrl.searchParams.get('format'))

  try {
    const job = await db.job.findFirst({
      where: { id, organizationId: result.auth.organizationId },
    })
    if (!job?.extractedJson) {
      return apiErrorResponse({
        code: 'NOT_READY',
        message: 'No extracted data',
        status: 404,
        requestId,
      })
    }

    let data: Record<string, unknown>
    try {
      data = JSON.parse(job.extractedJson) as Record<string, unknown>
    } catch {
      return apiErrorResponse({
        code: 'INVALID_DATA',
        message: 'Invalid extracted data',
        status: 500,
        requestId,
      })
    }

    const commonHeaders = {
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Request-Id': requestId,
    }

    if (format === 'csv') {
      return new NextResponse(toCsv(data), {
        headers: {
          ...commonHeaders,
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': buildExportAttachmentHeader(job.fileName, 'csv'),
        },
      })
    }

    if (format === 'xlsx') {
      const buf = await toXlsxBuffer(data, { sourceFileName: job.fileName })
      return new NextResponse(new Uint8Array(buf), {
        headers: {
          ...commonHeaders,
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': buildExportAttachmentHeader(job.fileName, 'xlsx'),
        },
      })
    }

    if (format === 'docx') {
      const buf = await toDocxBuffer(data, { sourceFileName: job.fileName })
      return new NextResponse(new Uint8Array(buf), {
        headers: {
          ...commonHeaders,
          'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'Content-Disposition': buildExportAttachmentHeader(job.fileName, 'docx'),
        },
      })
    }

    return new NextResponse(toJson(data), {
      headers: {
        ...commonHeaders,
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': buildExportAttachmentHeader(job.fileName, 'json'),
      },
    })
  } catch (e) {
    return handleRouteError(e, {
      requestId,
      route: '/api/v1/extractions/[id]/export',
      method: 'GET',
      organizationId: result.auth.organizationId,
      jobId: id,
      defaultMessage: 'Unable to export extraction result',
    })
  }
}
