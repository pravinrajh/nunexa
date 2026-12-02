"""
Heuristic line-item / table extraction from markdown or plain OCR text (no AI).

Preserves header→value relationships for common invoice/PO tables.
Does not invent amounts — only parses rows that look like tabular line items.
"""

from __future__ import annotations

import re
from typing import Any


_ROW_RE = re.compile(
    r"(?m)^(?P<desc>.{3,60}?)\s+"
    r"(?P<qty>\d+(?:\.\d+)?)\s+"
    r"(?:(?P<rate>[\d,]+(?:\.\d+)?)\s+)?"
    r"(?P<amount>[\d,]+(?:\.\d+)?)\s*$"
)

_SIMPLE_ROW_RE = re.compile(
    r"(?m)^(?P<desc>[A-Za-z][A-Za-z0-9 &\-/.]{2,40})\s+"
    r"(?P<qty>\d+)\s+"
    r"(?P<amount>[\d,]+(?:\.\d+)?)\s*$"
)

_HEADER_HINT = re.compile(
    r"(?i)(?:description|particulars|item).{0,40}(?:qty|quantity).{0,40}(?:amount|rate|price)"
)


def _to_float(raw: str) -> float | None:
    try:
        return float(raw.replace(",", "").replace("₹", "").strip())
    except ValueError:
        return None


def extract_line_items(text: str, *, page_number: int | None = None) -> list[dict[str, Any]]:
    """
    Extract candidate line items from text.
    Returns list of {description, qty, unit_price?, amount, page_number?, source_text}.
    """
    if not text or not text.strip():
        return []

    items: list[dict[str, Any]] = []
    seen: set[tuple[str, float | None, float | None]] = set()

    # Prefer sections that look like tables
    sections = re.split(r"(?m)^(?:##\s*Page\s+\d+\s*)", text)
    for section in sections:
        has_header = bool(_HEADER_HINT.search(section))
        for rx in (_ROW_RE, _SIMPLE_ROW_RE):
            for m in rx.finditer(section):
                desc = (m.group("desc") or "").strip(" |-")
                if not desc or re.match(r"(?i)^(description|particulars|item|qty|amount|total)\b", desc):
                    continue
                if re.search(r"(?i)sub\s*total|grand\s*total|total\s*amount|taxable", desc):
                    continue
                qty = _to_float(m.group("qty"))
                amount = _to_float(m.group("amount"))
                rate = None
                if "rate" in m.groupdict() and m.groupdict().get("rate"):
                    rate = _to_float(m.group("rate"))
                key = (desc.lower(), qty, amount)
                if key in seen:
                    continue
                seen.add(key)
                item: dict[str, Any] = {
                    "description": desc,
                    "qty": qty,
                    "amount": amount,
                    "source_text": m.group(0).strip(),
                    "method": "table_heuristic",
                    "confidence": 0.7 if has_header else 0.55,
                }
                if rate is not None:
                    item["unit_price"] = rate
                if page_number is not None:
                    item["page_number"] = page_number
                items.append(item)

    return items


def extract_line_items_by_page(pages: list[tuple[int, str]]) -> list[dict[str, Any]]:
    """pages: list of (page_number, text). Aggregates across pages without duplicating identical rows."""
    all_items: list[dict[str, Any]] = []
    seen: set[tuple[str, float | None, float | None]] = set()
    for page_no, text in pages:
        for item in extract_line_items(text, page_number=page_no):
            key = (str(item.get("description", "")).lower(), item.get("qty"), item.get("amount"))
            if key in seen:
                continue
            seen.add(key)
            all_items.append(item)
    return all_items
