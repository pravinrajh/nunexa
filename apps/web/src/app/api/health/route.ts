import { NextResponse } from 'next/server'
import { db } from '@/backend/db'

export async function GET() {
  try {
    await db.$queryRaw`SELECT 1`
    return NextResponse.json({
      ok: true,
      service: 'nunexa-web',
      phase: 'P4',
      database: 'up',
    })
  } catch (e) {
    return NextResponse.json(
      {
        ok: false,
        service: 'nunexa-web',
        database: 'down',
        error: e instanceof Error ? e.message : 'unknown',
      },
      { status: 503 },
    )
  }
}
