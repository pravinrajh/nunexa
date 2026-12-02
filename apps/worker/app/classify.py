"""
Stage 0 document classification — heuristics only (no AI).

Multi-signal weighted evidence. A single weak keyword never yields high confidence.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any


# Specific types stored on Job.classificationJson
DOC_TYPES = (
    "gst_invoice",
    "invoice_generic",
    "receipt",
    "purchase_order",
    "kyc_pan",
    "kyc_aadhaar",
    "business_document",
    "general",
    "unknown",
)

# Families used by rules profiles / golden metrics
FAMILY_MAP = {
    "gst_invoice": "invoice",
    "invoice_generic": "invoice",
    "receipt": "receipt",
    "purchase_order": "po",
    "kyc_pan": "kyc",
    "kyc_aadhaar": "kyc",
    "business_document": "general",
    "general": "general",
    "unknown": "unknown",
}

CLASSIFIER_VERSION = "p4-classify-1.0"

# Minimum confidence to emit a non-unknown type
HIGH_CONFIDENCE = 0.72
MEDIUM_CONFIDENCE = 0.45


@dataclass
class Evidence:
    signal: str
    weight: float
    detail: str = ""


@dataclass
class ClassificationResult:
    doc_type: str
    doc_family: str
    confidence: float
    uncertain: bool
    evidence: list[Evidence] = field(default_factory=list)
    classifier_version: str = CLASSIFIER_VERSION

    def to_dict(self) -> dict[str, Any]:
        return {
            "doc_type": self.doc_type,
            "doc_family": self.doc_family,
            "doc_type_confidence": round(self.confidence, 4),
            "uncertain": self.uncertain,
            "classifier_version": self.classifier_version,
            "evidence": [
                {"signal": e.signal, "weight": e.weight, "detail": e.detail} for e in self.evidence
            ],
        }


def _score_patterns(text: str, patterns: list[tuple[str, float, str]]) -> tuple[float, list[Evidence]]:
    score = 0.0
    evidence: list[Evidence] = []
    for pattern, weight, label in patterns:
        if re.search(pattern, text, re.I | re.M):
            score += weight
            evidence.append(Evidence(signal=label, weight=weight, detail=pattern))
    return score, evidence


def classify_document_text(text: str, *, page_count: int = 1) -> ClassificationResult:
    """
    Classify from OCR/markdown text using multi-signal scores.
    Returns unknown/uncertain when no family clears MEDIUM_CONFIDENCE.
    """
    raw = text or ""
    t = raw.upper()
    scores: dict[str, float] = {k: 0.0 for k in DOC_TYPES if k != "unknown"}
    evidence_by_type: dict[str, list[Evidence]] = {k: [] for k in scores}

    # --- GST / Tax Invoice ---
    gst_patterns = [
        (r"\bTAX\s+INVOICE\b", 0.35, "tax_invoice_heading"),
        (r"\bGSTIN\b\s*[:\-]?\s*[0-9A-Z]{15}", 0.40, "gstin_present"),
        (r"\bGSTIN\b", 0.15, "gstin_label"),
        (r"\bCGST\b", 0.12, "cgst"),
        (r"\bSGST\b", 0.12, "sgst"),
        (r"\bIGST\b", 0.12, "igst"),
        (r"\bHSN\b", 0.10, "hsn"),
        (r"INVOICE\s*(?:NO|NUMBER|#)", 0.15, "invoice_number_label"),
    ]
    s, ev = _score_patterns(raw, gst_patterns)
    scores["gst_invoice"] += s
    evidence_by_type["gst_invoice"].extend(ev)

    # --- Generic invoice ---
    inv_patterns = [
        (r"\bINVOICE\b", 0.20, "invoice_word"),
        (r"INVOICE\s*(?:NO|NUMBER|#)", 0.25, "invoice_number_label"),
        (r"BILL\s*TO|SOLD\s*TO", 0.12, "bill_to"),
        (r"SUB\s*TOTAL|GRAND\s*TOTAL|TOTAL\s*AMOUNT", 0.15, "totals"),
        (r"₹|INR\b|Rs\.?", 0.08, "inr_currency"),
    ]
    s, ev = _score_patterns(raw, inv_patterns)
    scores["invoice_generic"] += s
    evidence_by_type["invoice_generic"].extend(ev)

    # Prefer gst_invoice over invoice_generic when GST signals present
    if scores["gst_invoice"] >= 0.40:
        scores["invoice_generic"] *= 0.5

    # --- Receipt ---
    receipt_patterns = [
        (r"\bRECEIPT\b", 0.35, "receipt_heading"),
        (r"\bCASH\s*MEMO\b", 0.30, "cash_memo"),
        (r"THANK\s*YOU\s*FOR\s*(?:YOUR\s*)?(?:VISIT|PURCHASE)", 0.20, "thank_you"),
        (r"\bPOS\b|\bTERMINAL\b", 0.10, "pos"),
    ]
    s, ev = _score_patterns(raw, receipt_patterns)
    scores["receipt"] += s
    evidence_by_type["receipt"].extend(ev)

    # --- Purchase order ---
    po_patterns = [
        (r"\bPURCHASE\s+ORDER\b", 0.45, "po_heading"),
        (r"\bPO\s*(?:NUMBER|NO|#)\b", 0.30, "po_number"),
        (r"\bSHIP\s*TO\b", 0.10, "ship_to"),
        (r"\bDELIVERY\s*DATE\b", 0.08, "delivery_date"),
    ]
    s, ev = _score_patterns(raw, po_patterns)
    scores["purchase_order"] += s
    evidence_by_type["purchase_order"].extend(ev)

    # --- KYC PAN ---
    pan_patterns = [
        (r"PERMANENT\s+ACCOUNT\s+NUMBER", 0.45, "pan_heading"),
        (r"\bPAN\s*(?:CARD)?\b", 0.20, "pan_word"),
        (r"(?m)^PAN\s*[:\-]?\s*[A-Z]{5}\d{4}[A-Z]\b", 0.40, "pan_value"),
        (r"INCOME\s+TAX\s+DEPARTMENT", 0.25, "it_dept"),
    ]
    s, ev = _score_patterns(raw, pan_patterns)
    scores["kyc_pan"] += s
    evidence_by_type["kyc_pan"].extend(ev)

    # --- KYC Aadhaar ---
    aadhaar_patterns = [
        (r"\bAADHAAR\b|\bAADHAR\b", 0.40, "aadhaar_word"),
        (r"UNIQUE\s+IDENTIFICATION\s+AUTHORITY", 0.35, "uidai"),
        (r"\b\d{4}\s\d{4}\s\d{4}\b", 0.20, "aadhaar_number_format"),
        (r"VID\b|VIRTUAL\s+ID", 0.10, "vid"),
    ]
    s, ev = _score_patterns(raw, aadhaar_patterns)
    scores["kyc_aadhaar"] += s
    evidence_by_type["kyc_aadhaar"].extend(ev)

    # --- Business / general ---
    if re.search(r"\bAGREEMENT\b|\bCONTRACT\b|\bQUOTATION\b|\bPROFORMA\b", t):
        scores["business_document"] += 0.35
        evidence_by_type["business_document"].append(
            Evidence("business_keyword", 0.35, "agreement/contract/quotation")
        )
    if len(raw.strip()) > 80 and max(scores.values()) < 0.25:
        scores["general"] += 0.30
        evidence_by_type["general"].append(Evidence("nonempty_unmatched", 0.30, "fallback_general"))

    # Page-count soft prior: multi-page KYC less likely than invoice/PO
    if page_count > 2:
        scores["kyc_pan"] *= 0.85
        scores["kyc_aadhaar"] *= 0.85
        scores["receipt"] *= 0.9

    best_type = max(scores, key=lambda k: scores[k])
    best_score = scores[best_type]

    # Normalize confidence into 0..1 (cap raw score contribution)
    confidence = min(0.98, best_score)

    # Require at least two independent evidence items OR a strong single signal (≥0.40)
    ev_list = evidence_by_type[best_type]
    strong_single = any(e.weight >= 0.40 for e in ev_list)
    if len(ev_list) < 2 and not strong_single:
        confidence = min(confidence, 0.40)

    if confidence < MEDIUM_CONFIDENCE:
        return ClassificationResult(
            doc_type="unknown",
            doc_family="unknown",
            confidence=round(confidence, 4),
            uncertain=True,
            evidence=ev_list[:8],
        )

    uncertain = confidence < HIGH_CONFIDENCE
    return ClassificationResult(
        doc_type=best_type,
        doc_family=FAMILY_MAP.get(best_type, "unknown"),
        confidence=round(confidence, 4),
        uncertain=uncertain,
        evidence=ev_list[:8],
    )


def guess_doc_family(text: str) -> str:
    """Backward-compatible family string for golden metrics (`invoice`|`po`|`kyc`|…)."""
    return classify_document_text(text).doc_family
