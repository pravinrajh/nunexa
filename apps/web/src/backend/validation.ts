/**
 * Soft validation for extracted payloads.
 * Never blocks export — only produces warnings for UI / API.
 */

function toNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v !== 'string') return null
  const cleaned = v.replace(/[₹$,\s]/g, '').replace(/Rs\.?/i, '')
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : null
}

function isBlank(v: unknown): boolean {
  return v == null || (typeof v === 'string' && v.trim() === '')
}

export type ValidationResult = {
  ok: boolean
  review_required: boolean
  manually_corrected?: boolean
  warnings: string[]
  missing_required: string[]
}

export function validateExtraction(
  extracted: Record<string, unknown> | null | undefined,
  selectedFields?: Array<{ name: string; required?: boolean }> | null,
  opts?: { manuallyCorrected?: boolean },
): ValidationResult {
  const data = extracted ?? {}
  const warnings: string[] = []
  const missing_required: string[] = []

  for (const f of selectedFields ?? []) {
    if (!f?.name || !f.required) continue
    if (isBlank(data[f.name])) missing_required.push(f.name)
  }

  const gstin = data.gstin
  if (typeof gstin === 'string' && gstin.trim()) {
    const g = gstin.trim().toUpperCase()
    if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) {
      warnings.push('GSTIN format looks invalid (expected 15-character GSTIN).')
    }
  }

  const pan = data.pan
  if (typeof pan === 'string' && pan.trim()) {
    if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/i.test(pan.trim())) {
      warnings.push('PAN format looks invalid.')
    }
  }

  const taxable =
    toNumber(data.taxable_amount) ?? toNumber(data.subtotal) ?? toNumber(data.taxable)
  const cgst = toNumber(data.cgst) ?? 0
  const sgst = toNumber(data.sgst) ?? 0
  const igst = toNumber(data.igst) ?? 0
  const tax = toNumber(data.tax_amount)
  const total = toNumber(data.total_amount) ?? toNumber(data.grand_total)

  if (taxable != null && total != null) {
    const taxSum = tax != null ? tax : cgst + sgst + igst
    const expected = taxable + taxSum
    if (Math.abs(expected - total) > Math.max(1, total * 0.02)) {
      warnings.push(
        `Totals may not add up: taxable (${taxable}) + tax (${taxSum}) ≈ ${expected}, but total is ${total}.`,
      )
    }
  }

  const review_required = missing_required.length > 0
  return {
    ok: !review_required && warnings.length === 0,
    review_required,
    manually_corrected: opts?.manuallyCorrected ?? false,
    warnings,
    missing_required,
  }
}
