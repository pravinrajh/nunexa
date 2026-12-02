"""Soft financial / required-field validation (mirrors web validation.ts)."""

from __future__ import annotations

import re
from typing import Any


def _num(v: Any) -> float | None:
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return float(v)
    if not isinstance(v, str):
        return None
    cleaned = re.sub(r"[₹$,\s]", "", v)
    cleaned = re.sub(r"(?i)rs\.?", "", cleaned)
    try:
        return float(cleaned)
    except ValueError:
        return None


def _blank(v: Any) -> bool:
    return v is None or (isinstance(v, str) and not v.strip())


def validate_extraction(
    extracted: dict[str, Any] | None,
    selected_fields: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    data = extracted or {}
    warnings: list[str] = []
    missing_required: list[str] = []

    for f in selected_fields or []:
        name = f.get("name")
        if not name or not f.get("required"):
            continue
        if _blank(data.get(name)):
            missing_required.append(name)

    gstin = data.get("gstin")
    if isinstance(gstin, str) and gstin.strip():
        g = gstin.strip().upper()
        if not re.fullmatch(r"[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]", g):
            warnings.append("GSTIN format looks invalid (expected 15-character GSTIN).")

    pan = data.get("pan")
    if isinstance(pan, str) and pan.strip():
        if not re.fullmatch(r"[A-Z]{5}[0-9]{4}[A-Z]", pan.strip().upper()):
            warnings.append("PAN format looks invalid.")

    taxable = _num(data.get("taxable_amount")) or _num(data.get("subtotal")) or _num(data.get("taxable"))
    cgst = _num(data.get("cgst")) or 0.0
    sgst = _num(data.get("sgst")) or 0.0
    igst = _num(data.get("igst")) or 0.0
    tax = _num(data.get("tax_amount"))
    total = _num(data.get("total_amount")) or _num(data.get("grand_total"))

    if taxable is not None and total is not None:
        tax_sum = tax if tax is not None else (cgst + sgst + igst)
        expected = taxable + tax_sum
        if abs(expected - total) > max(1.0, total * 0.02):
            warnings.append(
                f"Totals may not add up: taxable ({taxable}) + tax ({tax_sum}) ≈ {expected}, "
                f"but total is {total}."
            )

    review_required = len(missing_required) > 0
    return {
        "ok": (not review_required) and len(warnings) == 0,
        "review_required": review_required,
        "warnings": warnings,
        "missing_required": missing_required,
    }
