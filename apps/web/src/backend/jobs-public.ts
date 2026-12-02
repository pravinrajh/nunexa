/** Shared job → public API shape */

function parseJson(raw: string | null) {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export function serializeExtraction(job: {
  id: string
  status: string
  stage: string | null
  templateId: string | null
  fileName: string
  pageCount: number | null
  billablePages: number | null
  classificationJson: string | null
  detectedFieldsJson: string | null
  extractedJson: string | null
  confidenceJson: string | null
  validationJson: string | null
  llmModelUsed: string | null
  usedFallback: boolean
  errorCode: string | null
  errorMessage: string | null
  createdAt: Date
  completedAt: Date | null
}) {
  return {
    id: job.id,
    status: job.status,
    stage: job.stage,
    template_id: job.templateId,
    file_name: job.fileName,
    classification: parseJson(job.classificationJson),
    detected_fields: parseJson(job.detectedFieldsJson),
    data: parseJson(job.extractedJson),
    confidence: parseJson(job.confidenceJson),
    validation: parseJson(job.validationJson) ?? {
      ok: job.status === 'completed',
      review_required: job.status === 'review_required',
      warnings: [],
      missing_required: [],
    },
    model_used: job.llmModelUsed,
    used_fallback: job.usedFallback,
    billable_pages: job.billablePages,
    page_count: job.pageCount,
    error_code: job.errorCode,
    error_message: job.errorMessage,
    created_at: job.createdAt,
    completed_at: job.completedAt,
    status_url: `/api/v1/extractions/${job.id}`,
  }
}
