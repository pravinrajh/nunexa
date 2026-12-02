import { Readable } from 'stream'
import { NextRequest, NextResponse } from 'next/server'
import { requireAuthorizedJob } from '@/backend/job-access'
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
  const { id } = await ctx.params
  const access = await requireAuthorizedJob(id)
  if ('error' in access) return withRequestIdHeader(access.error, requestId)
  const { job } = access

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

  try {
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
            download_path: `/api/jobs/${encodeURIComponent(job.id)}/file`,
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
    const inline = mode === 'inline' || mode === 'preview'
    const disposition = inline ? 'inline' : 'attachment'

    return new NextResponse(webStream, {
      headers: {
        'Content-Type': job.mimeType || metadata.contentType || 'application/octet-stream',
        'Content-Disposition': `${disposition}; filename="${safeName}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Request-Id': requestId,
        ...(metadata.contentLength > 0 ? { 'Content-Length': String(metadata.contentLength) } : {}),
      },
    })
  } catch (err) {
    return handleRouteError(err, {
      requestId,
      route: '/api/jobs/[id]/file',
      method: 'GET',
      organizationId: job.organizationId,
      jobId: job.id,
      defaultCode: 'STORAGE_UNAVAILABLE',
      defaultMessage: 'Unable to retrieve original document',
    })
  }
}
