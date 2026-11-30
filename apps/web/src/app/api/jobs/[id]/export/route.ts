import { NextRequest, NextResponse } from 'next/server'
import * as XLSX from 'xlsx'
import { db } from '@/backend/db'
import { requireSession } from '@/backend/session'
import { toCsv, toJson } from '@/backend/export'

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const session = await requireSession()
  const { id } = await ctx.params
  const format = (req.nextUrl.searchParams.get('format') || 'json').toLowerCase()

  const job = await db.job.findFirst({
    where: session?.user?.organizationId
      ? { id, organizationId: session.user.organizationId }
      : { id },
  })
  if (!job?.extractedJson) {
    return NextResponse.json({ error: { code: 'NOT_READY', message: 'No extracted data' } }, { status: 404 })
  }

  const data = JSON.parse(job.extractedJson) as Record<string, unknown>
  const base = job.fileName.replace(/\.[^.]+$/, '') || 'nunexa-export'

  if (format === 'csv') {
    return new NextResponse(toCsv(data), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${base}.csv"`,
      },
    })
  }

  if (format === 'xlsx') {
    const flat: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(data)) {
      if (k === '_confidence') continue
      flat[k] = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : v
    }
    const sheet = XLSX.utils.json_to_sheet([flat])
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, sheet, 'Extract')
    const buf = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${base}.xlsx"`,
      },
    })
  }

  if (format === 'docx' || format === 'doc') {
    // Minimal Word-compatible HTML package
    const rows = Object.entries(data)
      .filter(([k]) => k !== '_confidence')
      .map(([k, v]) => `<tr><td><b>${escapeHtml(k)}</b></td><td>${escapeHtml(String(v ?? ''))}</td></tr>`)
      .join('')
    const html = `<html><body><h1>Nunexa extract</h1><table>${rows}</table></body></html>`
    return new NextResponse(html, {
      headers: {
        'Content-Type': 'application/msword',
        'Content-Disposition': `attachment; filename="${base}.doc"`,
      },
    })
  }

  return new NextResponse(toJson(data), {
    headers: {
      'Content-Type': 'application/json',
      'Content-Disposition': `attachment; filename="${base}.json"`,
    },
  })
}

function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
