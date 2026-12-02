"""
Last-resort Stage 3 extractor when no LLM key is configured (local smoke only).
Still uses extract(text, fields) shape — never preferred over Gemini.
"""

from __future__ import annotations

import re
from typing import Any

from .types import ExtractResult, FieldDef


class HeuristicExtractor:
    provider = "heuristic"

    async def extract(
        self,
        text: str,
        fields: list[FieldDef],
        instruction: str | None = None,
    ) -> ExtractResult:
        data: dict[str, Any] = {}
        confidence: dict[str, float] = {}
        for f in fields:
            val, conf = _find(text, f.name)
            data[f.name] = val
            if val is not None:
                confidence[f.name] = conf
        data["_confidence"] = confidence
        # Prefer a soft result over hard-fail when Gemini is unavailable —
        # empty OCR / odd field names still surface as review_required in the UI.
        if not any(v is not None for k, v in data.items() if k != "_confidence"):
            for f in fields:
                data.setdefault(f.name, None)
            data["_confidence"] = {f.name: 0.0 for f in fields}
        return ExtractResult(
            data=data,
            provider=self.provider,
            model="heuristic-v1",
            tokens_in=0,
            tokens_out=0,
        )


def _find(text: str, name: str) -> tuple[Any, float]:
    patterns = {
        "invoice_number": r"(?:invoice\s*(?:no|number|#)|inv\.?\s*no\.?)\s*[:\-]?\s*([A-Za-z0-9\-\/]+)",
        "gstin": r"(?:gstin)\s*[:\-]?\s*([0-9A-Z]{15})",
        "total_amount": r"(?:grand\s*total|total\s*amount|total)\s*[:\-]?\s*(?:INR|Rs\.?|₹)?\s*([0-9,]+\.?\d*)",
        "invoice_date": r"(?:invoice\s*date|dated)\s*[:\-]?\s*([0-9]{1,2}[\/\-][0-9]{1,2}[\/\-][0-9]{2,4})",
        "vendor_name": r"(?:vendor|supplier|seller)\s*[:\-]?\s*([^\n]{3,60})",
        "po_number": r"(?:po\s*(?:no|number|#)|purchase\s*order)\s*[:\-]?\s*([A-Za-z0-9\-\/]+)",
    }
    pat = patterns.get(name) or rf"{re.escape(name.replace('_', ' '))}\s*[:\-]?\s*([^\n]{{2,80}})"
    m = re.search(pat, text, re.I)
    if not m:
        return None, 0.0
    raw = m.group(1).strip()
    if name.endswith("amount") or name in {"subtotal", "cgst", "sgst", "igst"}:
        try:
            return float(raw.replace(",", "")), 0.6
        except ValueError:
            return raw, 0.5
    return raw, 0.65
