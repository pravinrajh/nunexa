/**
 * Estimated AI processing economics — NOT actual provider invoices.
 * Uses configurable paise rates so operators can tune without code changes.
 */

function envInt(name: string, fallback: number): number {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback
}

/** Default: ~₹0.02 / 1k input tokens, ~₹0.08 / 1k output (illustrative Flash-lite-ish). */
const INPUT_PAISE_PER_1K = () => envInt('AI_COST_INPUT_PAISE_PER_1K', 2)
const OUTPUT_PAISE_PER_1K = () => envInt('AI_COST_OUTPUT_PAISE_PER_1K', 8)
const OCR_PAISE_PER_PAGE = () => envInt('AI_COST_OCR_PAISE_PER_PAGE', 1)
const RULES_PAISE = () => envInt('AI_COST_RULES_FLAT_PAISE', 0)

export function estimateJobCostPaise(opts: {
  modelUsed?: string | null
  tokensIn?: number | null
  tokensOut?: number | null
  billablePages?: number | null
  usedFallback?: boolean | null
}): number {
  const model = (opts.modelUsed || '').toLowerCase()
  if (model.startsWith('rules:')) {
    return RULES_PAISE()
  }
  const pages = Math.max(0, opts.billablePages ?? 0)
  const tin = Math.max(0, opts.tokensIn ?? 0)
  const tout = Math.max(0, opts.tokensOut ?? 0)
  const llm =
    Math.ceil(tin / 1000) * INPUT_PAISE_PER_1K() + Math.ceil(tout / 1000) * OUTPUT_PAISE_PER_1K()
  const ocr = pages * OCR_PAISE_PER_PAGE()
  const fallbackBump = opts.usedFallback ? Math.ceil(llm * 0.1) : 0
  return llm + ocr + fallbackBump
}

export function buildProcessingMetrics(opts: {
  modelUsed?: string | null
  tokensIn?: number | null
  tokensOut?: number | null
  billablePages?: number | null
  usedFallback?: boolean | null
  totalProcessingMs?: number | null
  ocrEngine?: string | null
  attemptCount?: number | null
}): Record<string, unknown> {
  const estimated = estimateJobCostPaise(opts)
  return {
    estimated_cost_paise: estimated,
    estimated_cost_inr: estimated / 100,
    note: 'Estimated platform cost — not a provider invoice',
    model_used: opts.modelUsed ?? null,
    tokens_in: opts.tokensIn ?? null,
    tokens_out: opts.tokensOut ?? null,
    billable_pages: opts.billablePages ?? null,
    used_fallback: Boolean(opts.usedFallback),
    total_processing_ms: opts.totalProcessingMs ?? null,
    ocr_engine: opts.ocrEngine ?? null,
    attempt_count: opts.attemptCount ?? null,
    rates: {
      input_paise_per_1k: INPUT_PAISE_PER_1K(),
      output_paise_per_1k: OUTPUT_PAISE_PER_1K(),
      ocr_paise_per_page: OCR_PAISE_PER_PAGE(),
    },
  }
}
