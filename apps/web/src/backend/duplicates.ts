import { createHash } from 'crypto'
import { db } from '@/backend/db'

export function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

/** Exact byte-for-byte duplicate within the same organisation (excludes the current job). */
export async function findContentDuplicate(opts: {
  organizationId: string
  contentSha256: string
  excludeJobId?: string
}) {
  return db.job.findFirst({
    where: {
      organizationId: opts.organizationId,
      contentSha256: opts.contentSha256,
      ...(opts.excludeJobId ? { id: { not: opts.excludeJobId } } : {}),
      status: { notIn: ['canceled', 'cancelled'] },
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      fileName: true,
      status: true,
      createdAt: true,
    },
  })
}

function fieldValue(extracted: Record<string, unknown> | null, keys: string[]): string | null {
  if (!extracted) return null
  for (const k of keys) {
    const v = extracted[k]
    if (v == null || v === '') continue
    const s = String(v).trim().toUpperCase()
    if (s) return s
  }
  return null
}

/**
 * Soft business duplicate: same invoice_number + supplier GSTIN (or vendor) in recent org jobs.
 * Format-only — does not call government APIs.
 */
export async function findInvoiceBusinessDuplicate(opts: {
  organizationId: string
  extracted: Record<string, unknown>
  excludeJobId: string
  lookbackDays?: number
}) {
  const invoiceNumber = fieldValue(opts.extracted, [
    'invoice_number',
    'invoice_no',
    'inv_no',
    'bill_number',
  ])
  const gstin = fieldValue(opts.extracted, ['gstin', 'supplier_gstin', 'vendor_gstin', 'seller_gstin'])
  const vendor = fieldValue(opts.extracted, ['vendor_name', 'supplier_name', 'seller_name'])
  if (!invoiceNumber) return null
  if (!gstin && !vendor) return null

  const since = new Date(Date.now() - (opts.lookbackDays ?? 180) * 86400_000)
  const candidates = await db.job.findMany({
    where: {
      organizationId: opts.organizationId,
      id: { not: opts.excludeJobId },
      status: 'completed',
      createdAt: { gte: since },
      extractedJson: { not: null },
    },
    orderBy: { createdAt: 'desc' },
    take: 80,
    select: {
      id: true,
      fileName: true,
      createdAt: true,
      extractedJson: true,
    },
  })

  for (const row of candidates) {
    let parsed: Record<string, unknown> | null = null
    try {
      parsed = row.extractedJson ? (JSON.parse(row.extractedJson) as Record<string, unknown>) : null
    } catch {
      continue
    }
    const otherInv = fieldValue(parsed, ['invoice_number', 'invoice_no', 'inv_no', 'bill_number'])
    if (!otherInv || otherInv !== invoiceNumber) continue
    const otherGstin = fieldValue(parsed, ['gstin', 'supplier_gstin', 'vendor_gstin', 'seller_gstin'])
    const otherVendor = fieldValue(parsed, ['vendor_name', 'supplier_name', 'seller_name'])
    const gstinMatch = Boolean(gstin && otherGstin && gstin === otherGstin)
    const vendorMatch = Boolean(vendor && otherVendor && vendor === otherVendor)
    if (gstinMatch || vendorMatch) {
      return {
        id: row.id,
        file_name: row.fileName,
        created_at: row.createdAt,
        match: gstinMatch ? 'invoice_number+gstin' : 'invoice_number+vendor',
        invoice_number: invoiceNumber,
      }
    }
  }
  return null
}
