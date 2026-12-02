"""Heuristic document-type classification (no AI). Safe defaults → unknown."""

from __future__ import annotations

import re
from typing import Any


def classify_doc_type(preview_markdown: str, mime_hint: str | None = None) -> dict[str, Any]:
    text = (preview_markdown or "").lower()
    scores: dict[str, float] = {
        "gst_invoice": 0.0,
        "invoice_generic": 0.0,
        "purchase_order": 0.0,
        "receipt": 0.0,
        "kyc_aadhaar": 0.0,
        "kyc_pan": 0.0,
        "kyc_other": 0.0,
    }

    if re.search(r"\bgstin\b|\bcgst\b|\bsgst\b|\bigst\b|tax\s*invoice|hsn", text):
        scores["gst_invoice"] += 0.55
    if re.search(r"invoice\s*(?:no|number|#)|tax\s*invoice", text):
        scores["invoice_generic"] += 0.35
        scores["gst_invoice"] += 0.15
    if re.search(r"purchase\s*order|\bpo\s*(?:no|number|#)", text):
        scores["purchase_order"] += 0.6
    if re.search(r"\breceipt\b|amount\s*paid|payment\s*received|cash\s*memo", text):
        scores["receipt"] += 0.5
    if re.search(r"aadhaar|aadhar|uidai", text):
        scores["kyc_aadhaar"] += 0.7
    if re.search(r"\bpermanent\s*account\b|\bincome\s*tax\b|\bpan\b", text) and "invoice" not in text:
        scores["kyc_pan"] += 0.55
    if re.search(r"passport|voter\s*id|driving\s*licen[cs]e|kyc", text):
        scores["kyc_other"] += 0.4

    best = max(scores.items(), key=lambda x: x[1])
    if best[1] < 0.35:
        return {"doc_type": "unknown", "doc_type_confidence": 0.0, "scores": scores}
    return {
        "doc_type": best[0],
        "doc_type_confidence": round(min(0.95, best[1]), 2),
        "scores": scores,
    }
