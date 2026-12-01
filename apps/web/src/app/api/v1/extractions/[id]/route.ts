import { NextRequest, NextResponse } from 'next/server'
import { requireApiAuth, jsonError } from '@/backend/api-auth'
import { db } from '@/backend/db'
import { serializeExtraction } from '@/backend/jobs-public'

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const result = await requireApiAuth(req, 'extract:read')
  if ('error' in result) return result.error
  const { id } = await ctx.params

  const job = await db.job.findFirst({
    where: { id, organizationId: result.auth.organizationId },
  })
  if (!job) return jsonError('JOB_NOT_FOUND', 'Job not found', 404)
  return NextResponse.json(serializeExtraction(job))
}
