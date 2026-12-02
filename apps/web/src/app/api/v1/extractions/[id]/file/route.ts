import { Readable } from 'stream'
import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth } from '@/backend/api-auth'
import { db } from '@/backend/db'
import {
  getDownloadTargetWithFallback,
  getStorageStreamWithFallback,
  sanitizeContentDispositionFilename,
} from '@/backend/storage'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const requestId = getOrCreateRequestId(req)
  const result = await requireApiAuth(req, 'extract:read')
  if ('error' in result) return withRequestIdHeader(result.error, requestId)
  const { id } = await ctx.params

  try {
    const job = await db.job.findFirst({
      where: { id, organizationId: result.auth.organizationId },
    })
    if (!job) {
      return apiErrorResponse({
        code: 'JOB_NOT_FOUND',
        message: 'Job not found',
        status: 404,
        requestId,
      })
    }

    if (job.originalDeletedAt) {
      return apiErrorResponse({
        code: 'ORIGINAL_DELETED',
        message: 'Original document has been deleted',
        status: 410,
        requestId,
      })
    }

    if (!job.storageKey || job.storageKey === 'pending') {
      return apiErrorResponse({
        code: 'OBJECT_NOT_FOUND',
        message: 'Original document is unavailable',
        status: 404,
        requestId,
      })
    }

    const mode = (req.nextUrl.searchParams.get('mode') || 'download').toLowerCase()
    const ttlParam = Number(req.nextUrl.searchParams.get('expires_in') || 120)
    const expiresInSeconds = Number.isFinite(ttlParam)
      ? Math.min(300, Math.max(30, Math.floor(ttlParam)))
      : 120

    if (mode === 'url') {
      const target = await getDownloadTargetWithFallback(job.storageKey, {
        expiresInSeconds,
        downloadFileName: job.fileName,
        contentType: job.mimeType,
      })

      if (target.mode === 'signed_url') {
        return withRequestIdHeader(
          NextResponse.json(
            {
              url: target.url,
              expires_in_seconds: target.expiresInSeconds,
              file_name: job.fileName,
              mime_type: job.mimeType,
            },
            { headers: { 'Cache-Control': 'private, no-store' } },
          ),
          requestId,
        )
      }

      return withRequestIdHeader(
        NextResponse.json(
          {
            url: null,
            download_path: `/api/v1/extractions/${encodeURIComponent(job.id)}/file`,
            file_name: job.fileName,
            mime_type: job.mimeType,
          },
          { headers: { 'Cache-Control': 'private, no-store' } },
        ),
        requestId,
      )
    }

    const { stream, metadata } = await getStorageStreamWithFallback(job.storageKey)
    const safeName = sanitizeContentDispositionFilename(job.fileName)
    const webStream = Readable.toWeb(stream) as ReadableStream<Uint8Array>

    return new NextResponse(webStream, {
      headers: {
        'Content-Type': job.mimeType || metadata.contentType || 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${safeName}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Request-Id': requestId,
        ...(metadata.contentLength > 0 ? { 'Content-Length': String(metadata.contentLength) } : {}),
      },
    })
  } catch (err) {
    return handleRouteError(err, {
      requestId,
      route: '/api/v1/extractions/[id]/file',
      method: 'GET',
      organizationId: result.auth.organizationId,
      jobId: id,
      defaultCode: 'STORAGE_UNAVAILABLE',
      defaultMessage: 'Unable to retrieve original document',
    })
  }
}
