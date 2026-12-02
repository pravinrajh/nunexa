import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { getOrCreateRequestId } from '@/backend/http'
import { logger } from '@/backend/logger'

export async function GET(req: NextRequest) {
  const requestId = getOrCreateRequestId(req)
  try {
    await db.$queryRaw`SELECT 1`
    return NextResponse.json(
      {
        ok: true,
        service: 'nunexa-web',
        database: 'up',
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store',
          'X-Request-Id': requestId,
        },
      },
    )
  } catch (e) {
    logger.error('health_check_failed', {
      request_id: requestId,
      route: '/api/health',
      method: 'GET',
      error_category: 'database',
      error: e,
    })
    return NextResponse.json(
      {
        ok: false,
        service: 'nunexa-web',
        database: 'down',
      },
      {
        status: 503,
        headers: {
          'Cache-Control': 'no-store',
          'X-Request-Id': requestId,
        },
      },
    )
  }
}
