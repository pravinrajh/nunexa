"""
Indian business document validation (Phase 4).

Format checks and arithmetic consistency only — NOT government-record verification.
Never invents missing values to force totals to reconcile.
"""

from __future__ import annotations

import re
from typing import Any


GSTIN_RE = re.compile(r"^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$")
GSTIN_CODEPOINT = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
PAN_RE = re.compile(r"^[A-Z]{5}[0-9]{4}[A-Z]$")
AADHAAR_RE = re.compile(r"^\d{4}\s?\d{4}\s?\d{4}$")
PIN_RE = re.compile(r"^[1-9][0-9]{5}$")
MOBILE_RE = re.compile(r"^(?:\+91[\-\s]?)?[6-9]\d{9}$")
DATE_RE = re.compile(r"^(\d{1,2})[\-/](\d{1,2})[\-/](\d{2,4})$")


def _as_float(value: Any) -> float | None:
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)):
        return float(value)
    try:
        return float(str(value).replace(",", "").replace("₹", "").replace("INR", "").strip())
    except ValueError:
        return None


def _gstin_check_char(gstin14: str) -> str:
    """Statutory GSTIN check character for the first 14 characters (format-only)."""
    factor = 1
    total = 0
    for char in gstin14:
        digit = GSTIN_CODEPOINT.index(char)
        product = digit * factor
        total += product // 36 + product % 36
        factor = 2 if factor == 1 else 1
    check = (36 - (total % 36)) % 36
    return GSTIN_CODEPOINT[check]


def validate_gstin(value: Any) -> dict[str, Any]:
    s = str(value or "").strip().upper()
    if not GSTIN_RE.match(s):
        return {
            "field": "gstin",
            "valid": False,
            "code": "GSTIN_FORMAT_INVALID",
            "message": "GSTIN must match 15-character statutory format",
            "officially_verified": False,
        }
    expected = _gstin_check_char(s[:14])
    if s[14] != expected:
        return {
            "field": "gstin",
            "valid": False,
            "code": "GSTIN_CHECKSUM_INVALID",
            "message": "GSTIN check character does not match statutory checksum",
            "officially_verified": False,
        }
    return {
        "field": "gstin",
        "valid": True,
        "code": "OK",
        "message": None,
        "officially_verified": False,
    }


def validate_pan(value: Any) -> dict[str, Any]:
    s = str(value or "").strip().upper()
    ok = bool(PAN_RE.match(s))
    return {
        "field": "pan",
        "valid": ok,
        "code": "OK" if ok else "PAN_FORMAT_INVALID",
        "message": None if ok else "PAN must match AAAAA9999A format",
        "officially_verified": False,
    }


def validate_aadhaar(value: Any) -> dict[str, Any]:
    s = str(value or "").strip()
    ok = bool(AADHAAR_RE.match(s))
    return {
        "field": "aadhaar_number",
        "valid": ok,
        "code": "OK" if ok else "AADHAAR_FORMAT_INVALID",
        "message": None if ok else "Aadhaar must be 12 digits",
        "officially_verified": False,
    }


def validate_indian_date(value: Any) -> dict[str, Any]:
    s = str(value or "").strip()
    m = DATE_RE.match(s)
    if not m:
        return {
            "field": "date",
            "valid": False,
            "code": "DATE_FORMAT_INVALID",
            "message": "Expected DD/MM/YYYY or DD-MM-YYYY",
        }
    d, mo, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if y < 100:
        y += 2000
    ok = 1 <= d <= 31 and 1 <= mo <= 12 and 1900 <= y <= 2100
    return {
        "field": "date",
        "valid": ok,
        "code": "OK" if ok else "DATE_VALUE_INVALID",
        "message": None if ok else "Date components out of range",
    }


def validate_mobile(value: Any) -> dict[str, Any]:
    s = str(value or "").strip()
    ok = bool(MOBILE_RE.match(s))
    return {
        "field": "phone",
        "valid": ok,
        "code": "OK" if ok else "MOBILE_FORMAT_INVALID",
        "message": None if ok else "Expected 10-digit Indian mobile",
    }


def validate_pincode(value: Any) -> dict[str, Any]:
    s = str(value or "").strip()
    ok = bool(PIN_RE.match(s))
    return {
        "field": "pincode",
        "valid": ok,
        "code": "OK" if ok else "PINCODE_FORMAT_INVALID",
        "message": None if ok else "Expected 6-digit Indian PIN code",
    }


def validate_tax_consistency(extracted: dict[str, Any], *, tolerance: float = 1.0) -> list[dict[str, Any]]:
    """
    Soft arithmetic checks. On failure, report issues without modifying values.
    """
    issues: list[dict[str, Any]] = []
    cgst = _as_float(extracted.get("cgst"))
    sgst = _as_float(extracted.get("sgst"))
    igst = _as_float(extracted.get("igst"))
    tax_amount = _as_float(extracted.get("tax_amount"))
    subtotal = _as_float(extracted.get("subtotal"))
    total = _as_float(extracted.get("total_amount"))

    if cgst is not None and sgst is not None and igst is not None and igst > 0 and (cgst + sgst) > 0:
        issues.append(
            {
                "code": "TAX_CGST_SGST_WITH_IGST",
                "valid": False,
                "message": "Document reports both CGST/SGST and IGST; verify manually",
                "fields": ["cgst", "sgst", "igst"],
            }
        )

    if cgst is not None and sgst is not None and tax_amount is not None:
        expected = cgst + sgst
        if abs(expected - tax_amount) > tolerance:
            issues.append(
                {
                    "code": "TAX_AMOUNT_MISMATCH",
                    "valid": False,
                    "message": f"cgst+sgst ({expected}) != tax_amount ({tax_amount})",
                    "fields": ["cgst", "sgst", "tax_amount"],
                }
            )

    if subtotal is not None and total is not None:
        taxish = tax_amount
        if taxish is None and cgst is not None and sgst is not None:
            taxish = cgst + sgst
        if taxish is None and igst is not None:
            taxish = igst
        if taxish is not None and abs((subtotal + taxish) - total) > tolerance:
            issues.append(
                {
                    "code": "TOTAL_MISMATCH",
                    "valid": False,
                    "message": f"subtotal+tax ({subtotal + taxish}) != total_amount ({total})",
                    "fields": ["subtotal", "total_amount"],
                }
            )

    return issues


def validate_line_items(line_items: list[dict[str, Any]], *, tolerance: float = 1.0) -> list[dict[str, Any]]:
    issues: list[dict[str, Any]] = []
    for idx, item in enumerate(line_items or []):
        qty = _as_float(item.get("qty"))
        rate = _as_float(item.get("unit_price") or item.get("rate"))
        amount = _as_float(item.get("amount"))
        if qty is not None and rate is not None and amount is not None:
            if abs(qty * rate - amount) > tolerance:
                issues.append(
                    {
                        "code": "LINE_ITEM_MATH_MISMATCH",
                        "valid": False,
                        "message": f"line[{idx}] qty*rate != amount",
                        "fields": [f"line_items[{idx}]"],
                        "index": idx,
                    }
                )
    return issues


FIELD_VALIDATORS = {
    "gstin": validate_gstin,
    "pan": validate_pan,
    "id_number": validate_pan,  # KYC PAN fixtures use id_number
    "aadhaar_number": validate_aadhaar,
    "phone": validate_mobile,
    "mobile": validate_mobile,
    "pincode": validate_pincode,
    "pin_code": validate_pincode,
    "invoice_date": validate_indian_date,
    "po_date": validate_indian_date,
    "dob": validate_indian_date,
    "date": validate_indian_date,
}


def validate_extraction(
    extracted: dict[str, Any],
    *,
    line_items: list[dict[str, Any]] | None = None,
    doc_family: str | None = None,
) -> dict[str, Any]:
    """
    Run field format validators + soft financial checks.
    Preserves original values; returns structured validation report.
    """
    field_results: list[dict[str, Any]] = []
    for key, value in (extracted or {}).items():
        if key.startswith("_") or value in (None, ""):
            continue
        validator = FIELD_VALIDATORS.get(key)
        if not validator:
            continue
        result = validator(value)
        result["field"] = key
        field_results.append(result)

    issues = validate_tax_consistency(extracted or {})
    if line_items:
        issues.extend(validate_line_items(line_items))

    all_ok = all(r.get("valid", True) for r in field_results) and not issues
    return {
        "valid": all_ok,
        "doc_family": doc_family,
        "fields": field_results,
        "issues": issues,
        "official_verification": False,
        "note": "Format and arithmetic checks only; not government-record verified",
    }
