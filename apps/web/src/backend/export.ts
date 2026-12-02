import path from 'path'
import ExcelJS from 'exceljs'
import {
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx'

export type ExportFormat = 'json' | 'csv' | 'xlsx' | 'docx'

const FORMULA_TRIGGER_RE = /^[\u0000-\u0020]*[=+\-@]|^[\t\r]/

/**
 * Neutralize CSV/spreadsheet formula injection (`=`, `+`, `-`, `@`, leading tab/CR).
 */
export function escapeCsvFormula(value: string): string {
  if (!value) return value
  return FORMULA_TRIGGER_RE.test(value) ? `'${value}` : value
}

export function sanitizeExportBaseName(fileName: string | null | undefined): string {
  const raw = String(fileName || '').replace(/\\/g, '/')
  const base = path.posix.basename(raw).replace(/\.[^.]+$/, '')
  const cleaned = base
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^[._-]+/, '')
    .slice(0, 96)
  return cleaned || 'nunexa-export'
}

export function buildExportAttachmentHeader(
  fileName: string | null | undefined,
  ext: ExportFormat,
): string {
  const safeBase = sanitizeExportBaseName(fileName)
  return `attachment; filename="${safeBase}.${ext}"`
}

export function stripInternalMeta(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(data)) {
    if (k === '_confidence') continue
    out[k] = v
  }
  return out
}

function formatScalarOrJson(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

function csvCell(value: unknown): string {
  const safe = escapeCsvFormula(formatScalarOrJson(value))
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`
  }
  return safe
}

export function toCsv(data: Record<string, unknown>): string {
  const clean = stripInternalMeta(data)
  const keys = Object.keys(clean)
  if (keys.length === 0) return '\n'
  const header = keys.map((k) => csvCell(k)).join(',')
  const row = keys.map((k) => csvCell(clean[k])).join(',')
  return `${header}\n${row}\n`
}

export function toJson(data: Record<string, unknown>): string {
  return JSON.stringify(stripInternalMeta(data), null, 2)
}

function safeWorkbookSheetName(raw: string, used: Set<string>): string {
  const cleaned = raw.replace(/[*?:\\/\[\]]/g, '_').slice(0, 28) || 'Nested'
  let candidate = cleaned
  let idx = 2
  while (used.has(candidate.toLowerCase())) {
    const suffix = `_${idx++}`
    candidate = `${cleaned.slice(0, 31 - suffix.length)}${suffix}`
  }
  used.add(candidate.toLowerCase())
  return candidate
}

function toExcelCellValue(value: unknown): string | number | boolean {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'boolean') return value
  const str = typeof value === 'string' ? value : JSON.stringify(value)
  // Always keep string literals safe from accidental formula evaluation
  return escapeCsvFormula(str)
}

export async function toXlsxBuffer(
  data: Record<string, unknown>,
  opts?: { sourceFileName?: string | null },
): Promise<Buffer> {
  const clean = stripInternalMeta(data)
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'Nunexa'
  workbook.created = new Date()

  const usedNames = new Set<string>(['extract'])
  const sheet = workbook.addWorksheet('Extract')
  const keys = Object.keys(clean)

  if (keys.length > 0) {
    sheet.columns = keys.map((k) => {
      const valText = formatScalarOrJson(clean[k])
      const width = Math.min(60, Math.max(14, k.length + 4, Math.min(48, valText.length + 4)))
      return { header: escapeCsvFormula(k), key: k, width }
    })
    const headerRow = sheet.getRow(1)
    headerRow.font = { bold: true }

    const rowValues: Record<string, string | number | boolean> = {}
    for (const k of keys) {
      rowValues[k] = toExcelCellValue(clean[k])
    }
    sheet.addRow(rowValues)
  } else {
    sheet.addRow(['No extracted fields'])
  }

  // Add dedicated sheets for array-of-objects fields (e.g. line_items) so structured tables stay navigable
  for (const [k, v] of Object.entries(clean)) {
    if (
      Array.isArray(v) &&
      v.length > 0 &&
      v.every((item) => item !== null && typeof item === 'object' && !Array.isArray(item))
    ) {
      const rows = v as Array<Record<string, unknown>>
      const nestedCols = Array.from(
        new Set(rows.flatMap((r) => Object.keys(r))),
      )
      if (nestedCols.length === 0) continue

      const subSheet = workbook.addWorksheet(safeWorkbookSheetName(k, usedNames))
      subSheet.columns = nestedCols.map((col) => ({
        header: escapeCsvFormula(col),
        key: col,
        width: Math.min(48, Math.max(14, col.length + 4)),
      }))
      subSheet.getRow(1).font = { bold: true }
      for (const r of rows) {
        const mapped: Record<string, string | number | boolean> = {}
        for (const col of nestedCols) {
          mapped[col] = toExcelCellValue(r[col])
        }
        subSheet.addRow(mapped)
      }
    }
  }

  if (opts?.sourceFileName) {
    workbook.title = sanitizeExportBaseName(opts.sourceFileName)
  }

  const ab = await workbook.xlsx.writeBuffer()
  return Buffer.from(ab)
}

function makeBorderedCell(text: string, bold = false): TableCell {
  const lines = text.split('\n')
  return new TableCell({
    borders: {
      top: { style: BorderStyle.SINGLE, size: 4, color: 'D1D5DB' },
      bottom: { style: BorderStyle.SINGLE, size: 4, color: 'D1D5DB' },
      left: { style: BorderStyle.SINGLE, size: 4, color: 'D1D5DB' },
      right: { style: BorderStyle.SINGLE, size: 4, color: 'D1D5DB' },
    },
    children: lines.map(
      (line) =>
        new Paragraph({
          children: [new TextRun({ text: line, bold })],
        }),
    ),
  })
}

function formatDocxFieldValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return JSON.stringify(value, null, 2)
}

export async function toDocxBuffer(
  data: Record<string, unknown>,
  opts?: { sourceFileName?: string | null },
): Promise<Buffer> {
  const clean = stripInternalMeta(data)
  const entries = Object.entries(clean)

  const tableRows: TableRow[] = [
    new TableRow({
      tableHeader: true,
      children: [makeBorderedCell('Field', true), makeBorderedCell('Value', true)],
    }),
    ...(entries.length > 0
      ? entries.map(
          ([k, v]) =>
            new TableRow({
              children: [
                makeBorderedCell(k, true),
                makeBorderedCell(formatDocxFieldValue(v), false),
              ],
            }),
        )
      : [
          new TableRow({
            children: [makeBorderedCell('Status', true), makeBorderedCell('No extracted fields')],
          }),
        ]),
  ]

  const children: Array<Paragraph | Table> = [
    new Paragraph({
      text: 'Nunexa Extraction Report',
      heading: HeadingLevel.HEADING_1,
    }),
    ...(opts?.sourceFileName
      ? [
          new Paragraph({
            children: [
              new TextRun({ text: 'Document: ', bold: true }),
              new TextRun({ text: String(opts.sourceFileName) }),
            ],
          }),
        ]
      : []),
    new Paragraph({ text: '' }),
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: tableRows,
    }),
  ]

  // Render array-of-objects fields (e.g., line_items) as structured sub-tables
  for (const [k, v] of entries) {
    if (
      Array.isArray(v) &&
      v.length > 0 &&
      v.every((item) => item !== null && typeof item === 'object' && !Array.isArray(item))
    ) {
      const rows = v as Array<Record<string, unknown>>
      const cols = Array.from(new Set(rows.flatMap((r) => Object.keys(r))))
      if (cols.length === 0) continue

      children.push(
        new Paragraph({ text: '' }),
        new Paragraph({ text: k, heading: HeadingLevel.HEADING_2 }),
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [
            new TableRow({
              tableHeader: true,
              children: cols.map((c) => makeBorderedCell(c, true)),
            }),
            ...rows.map(
              (r) =>
                new TableRow({
                  children: cols.map((c) => makeBorderedCell(formatScalarOrJson(r[c]), false)),
                }),
            ),
          ],
        }),
      )
    }
  }

  const doc = new Document({
    creator: 'Nunexa',
    title: sanitizeExportBaseName(opts?.sourceFileName),
    sections: [{ children }],
  })

  return Buffer.from(await Packer.toBuffer(doc))
}

export function normalizeExportFormat(raw: string | null | undefined): ExportFormat {
  const f = (raw || 'json').trim().toLowerCase()
  if (f === 'csv') return 'csv'
  if (f === 'xlsx') return 'xlsx'
  if (f === 'docx' || f === 'doc') return 'docx'
  return 'json'
}
