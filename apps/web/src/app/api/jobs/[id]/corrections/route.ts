import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/backend/db'
import { apiErrorResponse, getOrCreateRequestId, handleRouteError, withRequestIdHeader } from '@/backend/http'
import { requireAuthorizedJob } from '@/backend/job-access'
import { validateExtraction } from '@/backend/validation'

/**
 * Save human field corrections for a completed job.
 * Preserves the first original extraction snapshot under confidenceJson._original_extracted.
 * Does NOT write Document Memory / T3 rules.
 */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const requestId = getOrCreateRequestId(req)
  const { id } = await ctx.params
  const access = await requireAuthorizedJob(id)
  if ('error' in access) return withRequestIdHeader(access.error, requestId)
  const { job } = access

  try {
    if (!['completed', 'review_required'].includes(job.status) || !job.extractedJson) {
      return apiErrorResponse({
        code: 'INVALID_STATE',
        message: 'Corrections are only allowed on completed or review-required extractions',
        status: 409,
        requestId,
      })
    }

    const body = await req.json().catch(() => ({}))
    const corrections = body?.corrections
    if (!corrections || typeof corrections !== 'object' || Array.isArray(corrections)) {
      return apiErrorResponse({
        code: 'VALIDATION',
        message: 'corrections object is required',
        status: 400,
        requestId,
      })
    }

    let extracted: Record<string, unknown> = {}
    try {
      extracted = JSON.parse(job.extractedJson) as Record<string, unknown>
    } catch {
      extracted = {}
    }

    let confidence: Record<string, unknown> = {}
    try {
      confidence = job.confidenceJson ? (JSON.parse(job.confidenceJson) as Record<string, unknown>) : {}
    } catch {
      confidence = {}
    }

    if (!confidence._original_extracted) {
      confidence._original_extracted = { ...extracted }
    }

    const next = { ...extracted }
    const correctedFields: string[] = []
    for (const [key, value] of Object.entries(corrections as Record<string, unknown>)) {
      if (!key || key.startsWith('_')) continue
      next[key] = value
      correctedFields.push(key)
      confidence[key] = 0.99
      const meta = (confidence._meta as Record<string, unknown> | undefined) ?? {}
      meta[key] = {
        confidence: 0.99,
        band: 'high',
        method: 'user_correction',
        calibrated: false,
      }
      confidence._meta = meta
    }
    confidence._corrections = {
      fields: correctedFields,
      updated_at: new Date().toISOString(),
      note: 'User correction — not promoted to Document Memory',
    }

    // Re-validate after human edits: clears review_required once required fields are present.
    let selectedFields: Array<{ name: string; required?: boolean }> | null = null
    try {
      selectedFields = job.selectedFieldsJson ? JSON.parse(job.selectedFieldsJson) : null
    } catch {
      selectedFields = null
    }
    const revalidated = validateExtraction(next, selectedFields, { manuallyCorrected: true })
    let priorValidation: Record<string, unknown> = {}
    try {
      priorValidation = job.validationJson ? (JSON.parse(job.validationJson) as Record<string, unknown>) : {}
    } catch {
      priorValidation = {}
    }
    const validation = { ...priorValidation, ...revalidated }
    const nextStatus = revalidated.review_required ? 'review_required' : 'completed'

    const updated = await db.job.update({
      where: { id: job.id },
      data: {
        extractedJson: JSON.stringify(next),
        confidenceJson: JSON.stringify(confidence),
        validationJson: JSON.stringify(validation),
        status: nextStatus,
        stage: nextStatus === 'completed' ? 'done' : 'review_required',
      },
    })

    return withRequestIdHeader(
      NextResponse.json({
        job_id: updated.id,
        extracted: next,
        confidence,
        corrected_fields: correctedFields,
        status: updated.status,
        validation,
      }),
      requestId,
    )
  } catch (err) {
    return handleRouteError(err, {
      requestId,
      route: '/api/jobs/[id]/corrections',
      method: 'POST',
      defaultMessage: 'Unable to save corrections',
    })
  }
}
