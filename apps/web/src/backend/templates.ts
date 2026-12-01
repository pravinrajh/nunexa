export type TemplateField = {
  name: string
  type?: string
  required?: boolean
  description?: string
}

export type ExtractionRule = {
  field: string
  pattern: string
  group?: number
  transform?: string | null
  description?: string
}

export const INVOICE_FIELDS: TemplateField[] = [
  { name: 'invoice_number', type: 'string', required: true, description: 'Invoice / tax invoice number' },
  { name: 'invoice_date', type: 'date', required: true, description: 'Invoice date' },
  { name: 'vendor_name', type: 'string', required: true, description: 'Supplier / seller name' },
  { name: 'gstin', type: 'string', required: false, description: 'GSTIN' },
  { name: 'taxable_amount', type: 'number', required: false, description: 'Taxable value' },
  { name: 'cgst', type: 'number', required: false, description: 'CGST amount' },
  { name: 'sgst', type: 'number', required: false, description: 'SGST amount' },
  { name: 'igst', type: 'number', required: false, description: 'IGST amount' },
  { name: 'total_amount', type: 'number', required: true, description: 'Grand total' },
]

export const KYC_FIELDS: TemplateField[] = [
  { name: 'full_name', type: 'string', required: true, description: 'Full name as on ID' },
  { name: 'id_type', type: 'string', required: true, description: 'Aadhaar / PAN / Passport / DL' },
  { name: 'id_number', type: 'string', required: true, description: 'ID number' },
  { name: 'dob', type: 'date', required: false, description: 'Date of birth' },
  { name: 'address', type: 'string', required: false, description: 'Address on document' },
]

/** Starter regex rules for common India GST invoice labels (T3). */
export const INVOICE_STARTER_RULES: ExtractionRule[] = [
  {
    field: 'invoice_number',
    pattern: '(?:Invoice\\s*(?:No|Number|#)|Tax\\s*Invoice\\s*No)\\s*[:\\-]?\\s*([A-Za-z0-9\\-/]+)',
    group: 1,
    description: 'Invoice number label',
  },
  {
    field: 'invoice_date',
    pattern: '(?:Invoice\\s*Date|Date)\\s*[:\\-]?\\s*(\\d{1,2}[\\-/]\\d{1,2}[\\-/]\\d{2,4})',
    group: 1,
    description: 'Invoice date',
  },
  {
    field: 'gstin',
    pattern: '(?:GSTIN|GST\\s*No)\\s*[:\\-]?\\s*([0-9A-Z]{15})',
    group: 1,
    description: 'GSTIN',
  },
  {
    field: 'total_amount',
    pattern: '(?:Grand\\s*Total|Total\\s*Amount|Amount\\s*Payable)\\s*[:\\-]?\\s*[₹Rs\\.]*\\s*([\\d,]+(?:\\.\\d+)?)',
    group: 1,
    transform: 'remove_commas',
    description: 'Grand total',
  },
]

export const KYC_STARTER_RULES: ExtractionRule[] = [
  {
    field: 'full_name',
    pattern: '(?:Name|Full\\s*Name)\\s*[:\\-]?\\s*(.+?)(?:\\n|$)',
    group: 1,
    description: 'Name',
  },
  {
    field: 'id_number',
    pattern: '(?:Aadhaar|UID|PAN|Passport\\s*No|DL\\s*No)\\s*[:\\-]?\\s*([A-Za-z0-9\\s\\-/]+)',
    group: 1,
    description: 'ID number',
  },
  {
    field: 'dob',
    pattern: '(?:DOB|Date\\s*of\\s*Birth)\\s*[:\\-]?\\s*(\\d{1,2}[\\-/]\\d{1,2}[\\-/]\\d{2,4})',
    group: 1,
    description: 'DOB',
  },
]

export function serializeTemplate(row: {
  id: string
  name: string
  documentType: string
  fieldsJson: string
  instructions: string | null
  isPublished: boolean
  version: number
  extractionRulesJson: string | null
  primaryModel: string | null
  fallbackModelsJson: string | null
  createdAt: Date
  updatedAt: Date
}) {
  return {
    id: row.id,
    name: row.name,
    document_type: row.documentType,
    fields: safeJson(row.fieldsJson, []),
    instructions: row.instructions,
    is_published: row.isPublished,
    version: row.version,
    extraction_rules: safeJson(row.extractionRulesJson, []),
    primary_model: row.primaryModel,
    fallback_models: safeJson(row.fallbackModelsJson, []),
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  }
}

function safeJson(raw: string | null, fallback: unknown) {
  if (!raw) return fallback
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}
