"""Stage 3 extraction prompt builders — anti-hallucination first."""

from __future__ import annotations

from .extractors.types import FieldDef


def build_extraction_instruction(
    *,
    fields: list[FieldDef],
    doc_type: str | None = None,
    doc_family: str | None = None,
) -> str:
    field_lines = "\n".join(
        f"- {f.name} ({f.type or 'string'}{', required' if f.required else ''})"
        + (f": {f.description}" if f.description else "")
        for f in fields
    )
    dtype = doc_type or "unknown"
    family = doc_family or "unknown"
    return f"""You are a document field extractor for Indian business documents.
Document type: {dtype} (family: {family}).

Extract ONLY the listed fields from the document text.
Return a single JSON object with exactly those keys.
Use null for any value that is not clearly present in the source text.
Also include _confidence as an object of field→0..1 scores (evidence-based; do not inflate).

CRITICAL — NEVER invent or guess:
- Invoice numbers, PO numbers, contract numbers
- GSTIN, PAN, Aadhaar, or other identifiers
- Dates (preserve Indian DD/MM/YYYY when present)
- Monetary amounts, tax values (CGST/SGST/IGST), quantities
- Vendor or customer names/addresses

If a value cannot be established from the source document, return null.
Distinguish missing (null) from uncertain (null + lower _confidence).
Preserve exact identifier strings (do not reformat GSTIN/PAN).
Handle INR / ₹ / Indian number formatting (lakhs commas) when parsing amounts.
Extract line items only if requested as an array field — otherwise ignore tables.
Do not add keys that were not requested.
JSON only, no markdown fences.

Fields:
{field_lines}
"""


def build_user_document_prompt(instruction: str, text: str, *, max_chars: int = 120000) -> str:
    return f"{instruction}\n\nDocument text:\n{text[:max_chars]}\n\nJSON only, no markdown fences."
