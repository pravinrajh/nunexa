"""
T3 rules engine — regex extraction, no AI.
Also generates rule candidates after a successful LLM/heuristic extract.
Protects against catastrophic backtracking with bounded match windows.
"""

from __future__ import annotations

import re
from typing import Any

# Soft limit: reject absurdly long patterns / catastrophic constructs
_MAX_PATTERN_LEN = 500
_MAX_TEXT_WINDOW = 500_000


def validate_rule_pattern(pattern: str) -> bool:
    if not pattern or len(pattern) > _MAX_PATTERN_LEN:
        return False
    # Reject nested / possessive unbounded quantifiers that commonly cause ReDoS
    # (Python 3.11+ accepts possessive *+ / ++ / ?+ — still unsafe for memory rules.)
    if re.search(r"(\.\*){2,}|\(\.\*\)\+|(\+\+|\*\*|[*?+]\+)", pattern):
        return False
    try:
        re.compile(pattern)
    except re.error:
        return False
    return True


def apply_rules(
    text: str,
    rules: list[dict[str, Any]],
    required_fields: list[str] | None = None,
) -> dict[str, Any] | None:
    """
    Returns extracted dict + _confidence if all required fields found; else None (fall through to LLM).
    """
    if not rules:
        return None
    # Bound text size to limit catastrophic match time
    haystack = (text or "")[:_MAX_TEXT_WINDOW]
    data: dict[str, Any] = {}
    confidence: dict[str, float] = {}
    for rule in rules:
        field = rule.get("field")
        pattern = rule.get("pattern")
        if not field or not pattern:
            continue
        if not validate_rule_pattern(str(pattern)):
            continue
        group = int(rule.get("group") or 1)
        try:
            m = re.search(pattern, haystack, re.I | re.M)
        except re.error:
            continue
        if not m:
            continue
        try:
            raw = m.group(group)
        except IndexError:
            continue
        val = _transform((raw or "").strip(), rule.get("transform"))
        data[field] = val
        provenance = rule.get("provenance") or "rules"
        if provenance == "template":
            confidence[field] = 0.93
        elif provenance == "document_memory":
            confidence[field] = 0.90
        else:
            confidence[field] = 0.92

    need = required_fields or [r.get("field") for r in rules if r.get("field")]
    need = [n for n in need if n]
    if not need:
        return None
    if any(n not in data or data[n] in (None, "") for n in need):
        return None

    data["_confidence"] = confidence
    return data


def generate_rules_from_extraction(
    text: str,
    extracted: dict[str, Any],
) -> list[dict[str, Any]]:
    """Build simple label→value regex rules from successful extraction."""
    rules: list[dict[str, Any]] = []
    for field, value in extracted.items():
        if field.startswith("_") or value is None:
            continue
        sval = str(value).strip()
        if not sval or len(sval) > 80:
            continue
        # Find value in text and capture a short label before it
        idx = text.lower().find(sval.lower())
        if idx < 0:
            sval2 = sval.replace(",", "")
            idx = text.lower().find(sval2.lower())
            if idx >= 0:
                sval = sval2
            else:
                continue
        window = text[max(0, idx - 40) : idx]
        label_m = re.search(r"([A-Za-z][A-Za-z0-9 \-/]{1,30})\s*[:\-]?\s*$", window)
        if not label_m:
            continue
        label = label_m.group(1).strip()
        pattern = re.escape(label) + r"\s*[:\-]?\s*(.+?)(?:\s*$|\n)"
        if not validate_rule_pattern(pattern):
            continue
        transform = None
        if field.endswith("amount") or field in {"subtotal", "cgst", "sgst", "igst", "total_amount"}:
            transform = "remove_commas"
        rules.append(
            {
                "field": field,
                "pattern": pattern,
                "group": 1,
                "transform": transform,
                "description": f"Auto from label '{label}'",
                "provenance": "document_memory",
            }
        )
    return rules


def _transform(value: str, transform: str | None) -> Any:
    if not transform:
        return value
    if transform == "remove_commas":
        try:
            return float(value.replace(",", "").replace("₹", "").replace("INR", "").strip())
        except ValueError:
            return value
    if transform == "trim":
        return value.strip()
    return value
