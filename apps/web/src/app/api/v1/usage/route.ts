import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth } from '@/backend/api-auth'
import { usageByTemplate } from '@/backend/usage'

export async function GET(req: NextRequest) {
  const result = await requireApiAuth(req, 'usage:read')
  if ('error' in result) return result.error

  const from = req.nextUrl.searchParams.get('from')
  const to = req.nextUrl.searchParams.get('to')
  const summary = await usageByTemplate(
    result.auth.organizationId,
    from ? new Date(from) : undefined,
    to ? new Date(to) : undefined,
  )
  return NextResponse.json({ usage: summary, group_by: 'template' })
}
