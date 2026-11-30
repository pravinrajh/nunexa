"""
Stage 2 field detection — heuristics only (no AI).
"""

from __future__ import annotations

import re
from typing import Any

# Common India invoice / KYC label patterns → field name
LABEL_PATTERNS: list[tuple[str, str, str]] = [
    (r"invoice\s*(?:no|number|#)", "invoice_number", "string"),
    (r"inv\.?\s*no\.?", "invoice_number", "string"),
    (r"(?:tax\s*)?invoice\s*date|dated", "invoice_date", "date"),
    (r"gstin", "gstin", "string"),
    (r"\bpan\b", "pan", "string"),
    (r"vendor|supplier|seller|biller", "vendor_name", "string"),
    (r"bill\s*to|buyer|customer", "bill_to_name", "string"),
    (r"sub\s*total|subtotal", "subtotal", "number"),
    (r"\bcgst\b", "cgst", "number"),
    (r"\bsgst\b", "sgst", "number"),
    (r"\bigst\b", "igst", "number"),
    (r"total\s*tax|tax\s*amount", "tax_amount", "number"),
    (r"grand\s*total|total\s*amount|\btotal\b", "total_amount", "number"),
    (r"po\s*(?:no|number|#)|purchase\s*order", "po_number", "string"),
    (r"contract\s*(?:no|number)", "contract_number", "string"),
    (r"aadhaar|aadhar", "aadhaar_number", "string"),
    (r"email", "email", "string"),
    (r"phone|mobile|contact", "phone", "string"),
    (r"address", "address", "string"),
]


def detect_fields(preview_markdown: str) -> list[dict[str, Any]]:
    text = preview_markdown or ""
    lower = text.lower()
    found: list[dict[str, Any]] = []
    seen: set[str] = set()

    for pattern, name, ftype in LABEL_PATTERNS:
        if name in seen:
            continue
        if re.search(pattern, lower, re.I):
            sample = _sample_near(text, pattern)
            found.append(
                {
                    "name": name,
                    "type": ftype,
                    "required": name in {"invoice_number", "total_amount", "gstin"},
                    "description": f"Auto-detected from label matching /{pattern}/",
                    "sample": sample,
                    "confidence": 0.75 if sample else 0.55,
                }
            )
            seen.add(name)

    # Always offer a few generics if almost empty
    if len(found) < 2:
        for name, ftype in [
            ("document_title", "string"),
            ("total_amount", "number"),
            ("date", "date"),
        ]:
            if name not in seen:
                found.append(
                    {
                        "name": name,
                        "type": ftype,
                        "required": False,
                        "description": "Suggested field",
                        "sample": None,
                        "confidence": 0.4,
                    }
                )
                seen.add(name)

    return found


def _sample_near(text: str, pattern: str) -> str | None:
    m = re.search(pattern + r"\s*[:\-]?\s*([^\n]{0,80})", text, re.I)
    if not m:
        return None
    val = (m.group(1) or "").strip(" .-:\t")
    return val[:80] if val else None
