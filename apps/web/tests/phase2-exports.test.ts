import './test-harness'
import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import { unzipSync } from 'fflate'
import { NextRequest } from 'next/server'
import { fakeDb } from './fake-db'
import { setActiveSession } from './mock-next-auth'
import {
  buildExportAttachmentHeader,
  escapeCsvFormula,
  sanitizeExportBaseName,
  toCsv,
  toDocxBuffer,
  toJson,
  toXlsxBuffer,
} from '@/backend/export'
import { GET as exportUiJob } from '@/app/api/jobs/[id]/export/route'
import { GET as exportV1Job } from '@/app/api/v1/extractions/[id]/export/route'
import { createApiKey } from '@/backend/api-keys'

describe('Phase 2 WS3: Dependency security & export reliability (CSV/XLSX/DOCX/JSON)', () => {
  beforeEach(async () => {
    fakeDb.reset()
    setActiveSession(null)
    await fakeDb.organization.create({ data: { id: 'org_exp', name: 'Export Org', status: 'active' } })
  })

  it('escapes CSV formula injection triggers (=, +, -, @, whitespace/tab prefix) and quotes special chars', () => {
    assert.equal(escapeCsvFormula('=SUM(A1:A2)'), "'=SUM(A1:A2)")
    assert.equal(escapeCsvFormula('+1+1'), "'+1+1")
    assert.equal(escapeCsvFormula('-100'), "'-100")
    assert.equal(escapeCsvFormula('@IMPORTXML(...)'), "'@IMPORTXML(...)")
    assert.equal(escapeCsvFormula('  =CMD|calc'), "'  =CMD|calc")
    assert.equal(escapeCsvFormula('\t=1+1'), "'\t=1+1")
    assert.equal(escapeCsvFormula('INV-2026-001'), 'INV-2026-001')

    const csv = toCsv({
      _confidence: { invoice_no: 0.99 },
      formula_eq: '=1+1',
      formula_plus: '+cmd|/C calc',
      formula_minus: '-2+3',
      formula_at: '@SUM(1,2)',
      unicode_vendor: 'श्री गणेश ट्रेडर्स (₹1,250.50), "Quoted", Line1\nLine2',
      tamil: 'விலைப்பட்டியல்',
    })

    assert.ok(!csv.includes('_confidence'))
    assert.ok(csv.includes("'=1+1"))
    assert.ok(csv.includes("'+cmd|/C calc"))
    assert.ok(csv.includes("'-2+3"))
    assert.ok(csv.includes("'@SUM(1,2)"))
    assert.ok(csv.includes('श्री गणेश ट्रेडर्स'))
    assert.ok(csv.includes('விலைப்பட்டியல்'))
    assert.ok(csv.includes('""Quoted""'))
  })

  it('generates genuine readable XLSX workbooks via ExcelJS with nested line-item sheets and Unicode', async () => {
    const payload = {
      _confidence: { total: 0.95 },
      invoice_no: 'INV-2026-88',
      vendor: 'नमस्ते इंडिया प्रा. लि. — & <Co>',
      amount: 17700.5,
      dangerous: '=HYPERLINK("http://evil","click")',
      line_items: [
        { description: 'Cloud OCR — தமிழ்', qty: 2, total: 10000 },
        { description: 'GST 18%', qty: 1, total: 7700.5 },
      ],
    }

    const buf = await toXlsxBuffer(payload, { sourceFileName: 'gst_inv.pdf' })
    assert.equal(buf[0], 0x50) // 'P'
    assert.equal(buf[1], 0x4b) // 'K'

    const loaded = new ExcelJS.Workbook()
    await loaded.xlsx.load(buf as unknown as ArrayBuffer)
    const extractSheet = loaded.getWorksheet('Extract')
    assert.ok(extractSheet)
    assert.equal(extractSheet.getRow(1).getCell(1).value, 'invoice_no')
    assert.equal(extractSheet.getRow(2).getCell(1).value, 'INV-2026-88')
    assert.equal(extractSheet.getRow(2).getCell(2).value, 'नमस्ते इंडिया प्रा. लि. — & <Co>')
    assert.equal(extractSheet.getRow(2).getCell(3).value, 17700.5)
    assert.equal(extractSheet.getRow(2).getCell(4).value, "'=HYPERLINK(\"http://evil\",\"click\")")

    const lineItemsSheet = loaded.getWorksheet('line_items')
    assert.ok(lineItemsSheet)
    assert.equal(lineItemsSheet.getRow(2).getCell(1).value, 'Cloud OCR — தமிழ்')
    assert.equal(lineItemsSheet.getRow(3).getCell(3).value, 7700.5)
  })

  it('generates genuine OpenXML DOCX archives with Unicode, XML-special characters, and nested tables', async () => {
    const payload = {
      _confidence: { gstin: 0.98 },
      gstin: '29AAAAA0000A1ZY',
      supplier: 'Kaveri Traders & Sons <Bengaluru> ₹50,000',
      regional: 'हिन्दी / தமிழ் / ಕನ್ನಡ / বাংলা',
      metadata: { state: 'Karnataka', verified: true },
      line_items: [
        { item: 'Item A & B', amount: 25000 },
        { item: 'Item C > D', amount: 25000 },
      ],
    }

    const buf = await toDocxBuffer(payload, { sourceFileName: 'invoice_ka.pdf' })
    assert.equal(buf[0], 0x50)
    assert.equal(buf[1], 0x4b)

    const entries = unzipSync(new Uint8Array(buf))
    assert.ok(entries['word/document.xml'])
    const docXml = Buffer.from(entries['word/document.xml']).toString('utf8')
    assert.ok(docXml.includes('29AAAAA0000A1ZY'))
    assert.ok(docXml.includes('Kaveri Traders &amp; Sons &lt;Bengaluru&gt; ₹50,000'))
    assert.ok(docXml.includes('हिन्दी / தமிழ் / ಕನ್ನಡ / বাংলা'))
    assert.ok(docXml.includes('Item A &amp; B'))
    assert.ok(!docXml.includes('_confidence'))
  })

  it('handles large extraction results across JSON, CSV, XLSX, and DOCX cleanly', async () => {
    const large: Record<string, unknown> = {
      line_items: Array.from({ length: 150 }, (_, i) => ({
        line: i + 1,
        desc: `Item #${i + 1} — ₹${(i + 1) * 10}`,
        amount: (i + 1) * 10,
      })),
    }
    for (let i = 0; i < 200; i++) {
      large[`field_${i}`] = `value_${i}_₹`
    }

    const json = toJson(large)
    assert.equal(JSON.parse(json).field_199, 'value_199_₹')
    const csv = toCsv(large)
    assert.ok(csv.includes('field_199'))
    const xlsxBuf = await toXlsxBuffer(large)
    assert.ok(xlsxBuf.length > 5000)
    const docxBuf = await toDocxBuffer(large)
    assert.ok(docxBuf.length > 5000)
  })

  it('sanitizes filenames and Content-Disposition headers and serves genuine DOCX/XLSX on both export routes', async () => {
    assert.equal(sanitizeExportBaseName('../../etc/passwd"\r\nX-Evil: 1.pdf'), 'passwd___X-Evil__1')
    assert.equal(sanitizeExportBaseName('...'), 'nunexa-export')
    const hdr = buildExportAttachmentHeader('my\r\n"evil";invoice.pdf', 'xlsx')
    assert.ok(!hdr.includes('\r') && !hdr.includes('\n'))
    assert.equal(hdr, 'attachment; filename="my___evil__invoice.xlsx"')

    await fakeDb.job.create({
      data: {
        id: 'job_exp_1',
        organizationId: 'org_exp',
        userId: 'u_exp',
        fileName: 'evil"\r\nname.pdf',
        fileSize: 10,
        mimeType: 'application/pdf',
        storageKey: 'uploads/org_exp/job_exp_1/doc.pdf',
        status: 'completed',
        extractedJson: JSON.stringify({
          _confidence: { total: 0.9 },
          formula: '=1+1',
          vendor: 'தமிழ் வணிகம்',
        }),
      },
    })

    setActiveSession({ user: { id: 'u_exp', organizationId: 'org_exp', role: 'member' } })
    const uiDocx = await exportUiJob(
      new NextRequest('http://localhost/api/jobs/job_exp_1/export?format=doc'),
      { params: Promise.resolve({ id: 'job_exp_1' }) },
    )
    assert.equal(uiDocx.status, 200)
    assert.equal(
      uiDocx.headers.get('content-type'),
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    )
    assert.match(uiDocx.headers.get('content-disposition') || '', /^attachment; filename="evil___name\.docx"$/)
    const docxBytes = new Uint8Array(await uiDocx.arrayBuffer())
    assert.equal(docxBytes[0], 0x50)
    assert.equal(docxBytes[1], 0x4b)

    const apiKey = await createApiKey('org_exp', 'exp-key', ['extract:read'])
    const v1Xlsx = await exportV1Job(
      new NextRequest('http://localhost/api/v1/extractions/job_exp_1/export?format=xlsx', {
        headers: { authorization: `Bearer ${apiKey.api_key}` },
      }),
      { params: Promise.resolve({ id: 'job_exp_1' }) },
    )
    assert.equal(v1Xlsx.status, 200)
    assert.equal(
      v1Xlsx.headers.get('content-type'),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    )
    const xlsxBytes = new Uint8Array(await v1Xlsx.arrayBuffer())
    assert.equal(xlsxBytes[0], 0x50)
    assert.equal(xlsxBytes[1], 0x4b)
  })
})
