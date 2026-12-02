"""
Evidence-aware confidence scoring (Phase 4).

Scores are NOT calibrated probabilities. They combine method priors,
validation outcomes, and optional OCR caps.
"""

from __future__ import annotations

from typing import Any


HIGH = 0.85
MEDIUM = 0.65
LOW = 0.40

METHOD_BASE = {
    "template_regex": 0.93,
    "organization_rule": 0.91,
    "document_memory": 0.90,
    "rules": 0.92,
    "table_heuristic": 0.70,
    "heuristic": 0.62,
    "ocr_heuristic": 0.60,
    "llm": 0.78,
    "user_correction": 0.99,
}


def band(score: float) -> str:
    if score >= HIGH:
        return "high"
    if score >= MEDIUM:
        return "medium"
    if score >= LOW:
        return "low"
    return "review"


def score_field(
    *,
    method: str,
    llm_self_score: float | None = None,
    validation_ok: bool | None = None,
    ocr_page_cap: float | None = None,
    has_source_text: bool = False,
) -> dict[str, Any]:
    base = METHOD_BASE.get(method, 0.55)

    # Never trust LLM self-reported confidence above 0.85
    if method == "llm" and llm_self_score is not None:
        try:
            base = min(0.85, max(0.35, float(llm_self_score)))
        except (TypeError, ValueError):
            pass

    if validation_ok is False:
        base = max(0.25, base - 0.15)
    elif validation_ok is True:
        base = min(0.98, base + 0.02)

    if has_source_text:
        base = min(0.98, base + 0.02)

    if ocr_page_cap is not None:
        base = min(base, float(ocr_page_cap))

    base = max(0.0, min(1.0, base))
    return {
        "confidence": round(base, 4),
        "band": band(base),
        "method": method,
        "calibrated": False,
    }


def build_confidence_map(
    extracted: dict[str, Any],
    *,
    method: str,
    llm_confidence: dict[str, float] | None = None,
    validation: dict[str, Any] | None = None,
    ocr_page_cap: float | None = None,
    source_text_by_field: dict[str, str] | None = None,
) -> dict[str, Any]:
    """
    Returns {field: score, _meta: {field: {...}}} without claiming calibration.
    """
    field_validation: dict[str, bool] = {}
    for fr in (validation or {}).get("fields") or []:
        fname = fr.get("field")
        if fname:
            field_validation[fname] = bool(fr.get("valid"))

    # Soft financial issues downweight related fields
    issue_fields: set[str] = set()
    for issue in (validation or {}).get("issues") or []:
        for f in issue.get("fields") or []:
            issue_fields.add(str(f))

    out: dict[str, float] = {}
    meta: dict[str, Any] = {}
    for key, value in (extracted or {}).items():
        if key.startswith("_") or value is None:
            continue
        self_score = None
        if llm_confidence and key in llm_confidence:
            try:
                self_score = float(llm_confidence[key])
            except (TypeError, ValueError):
                self_score = None
        vok = field_validation.get(key)
        if key in issue_fields and vok is not False:
            vok = False
        scored = score_field(
            method=method,
            llm_self_score=self_score,
            validation_ok=vok,
            ocr_page_cap=ocr_page_cap,
            has_source_text=bool((source_text_by_field or {}).get(key)),
        )
        out[key] = scored["confidence"]
        meta[key] = scored

    out["_meta"] = meta  # type: ignore[assignment]
    out["_thresholds"] = {"high": HIGH, "medium": MEDIUM, "low": LOW, "calibrated": False}  # type: ignore[assignment]
    return out
