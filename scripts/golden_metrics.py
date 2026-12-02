#!/usr/bin/env python3
"""
P6/P4 golden-set metrics vs BRD §12 targets.
Runs T3 rules + production classifier on synthetic fixtures.
Reports header F1, doc-type accuracy, line-item F1 when expected.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "worker"))

from app.classify import guess_doc_family  # noqa: E402
from app.line_items import extract_line_items  # noqa: E402
from app.rules_engine import apply_rules  # noqa: E402

SAMPLES = ROOT / "fixtures" / "samples"

INVOICE_RULES = [
    {
        "field": "invoice_number",
        "pattern": r"(?:Invoice\s*(?:No|Number|#)|Tax\s*Invoice\s*No)\s*[:\-]?\s*([A-Za-z0-9\-/]+)",
        "group": 1,
        "provenance": "template",
    },
    {
        "field": "invoice_date",
        "pattern": r"(?:Invoice\s*Date|Date)\s*[:\-]?\s*(\d{1,2}[\-/]\d{1,2}[\-/]\d{2,4})",
        "group": 1,
        "provenance": "template",
    },
    {
        "field": "gstin",
        "pattern": r"(?:GSTIN|GST\s*No)\s*[:\-]?\s*([0-9A-Z]{15})",
        "group": 1,
        "provenance": "template",
    },
    {
        "field": "total_amount",
        "pattern": r"(?:Grand\s*Total|Total\s*Amount|Amount\s*Payable)\s*[:\-]?\s*[₹Rs\.]*\s*([\d,]+(?:\.\d+)?)",
        "group": 1,
        "transform": "remove_commas",
        "provenance": "template",
    },
    {
        "field": "vendor_name",
        "pattern": r"(?:Vendor\s*Name|Supplier)\s*[:\-]?\s*(.+?)(?:\n|$)",
        "group": 1,
        "provenance": "template",
    },
]

PO_RULES = [
    {
        "field": "po_number",
        "pattern": r"(?:PO\s*(?:Number|No|#))\s*[:\-]?\s*([A-Za-z0-9\-/]+)",
        "group": 1,
        "provenance": "template",
    },
    {
        "field": "po_date",
        "pattern": r"(?:PO\s*Date|Date)\s*[:\-]?\s*(\d{1,2}[\-/]\d{1,2}[\-/]\d{2,4})",
        "group": 1,
        "provenance": "template",
    },
    {
        "field": "gstin",
        "pattern": r"(?:GSTIN|GST\s*No)\s*[:\-]?\s*([0-9A-Z]{15})",
        "group": 1,
        "provenance": "template",
    },
    {
        "field": "total_amount",
        "pattern": r"(?:Total\s*Amount|Grand\s*Total)\s*[:\-]?\s*[₹Rs\.]*\s*([\d,]+(?:\.\d+)?)",
        "group": 1,
        "transform": "remove_commas",
        "provenance": "template",
    },
    {
        "field": "vendor_name",
        "pattern": r"(?:Vendor\s*Name|Supplier)\s*[:\-]?\s*(.+?)(?:\n|$)",
        "group": 1,
        "provenance": "template",
    },
]

KYC_RULES = [
    {
        "field": "full_name",
        "pattern": r"(?m)^Name\s*[:\-]?\s*([A-Z][A-Z\s]+)$",
        "group": 1,
        "provenance": "template",
    },
    {
        "field": "id_number",
        "pattern": r"(?m)^PAN\s*[:\-]?\s*([A-Z]{5}\d{4}[A-Z])$",
        "group": 1,
        "provenance": "template",
    },
    {
        "field": "dob",
        "pattern": r"(?:Date\s*of\s*Birth|DOB)\s*[:\-]?\s*(\d{1,2}[\-/]\d{1,2}[\-/]\d{2,4})",
        "group": 1,
        "provenance": "template",
    },
    {
        "field": "id_type",
        "pattern": r"(Permanent Account Number|PAN Card|Aadhaar)",
        "group": 1,
        "transform": "id_type_norm",
        "provenance": "template",
    },
]

RULES = {"invoice": INVOICE_RULES, "po": PO_RULES, "kyc": KYC_RULES}

TARGETS = {
    "gst_header_f1": 0.90,
    "doc_type_accuracy": 0.85,
}


def _norm(v):
    if isinstance(v, float):
        return round(v, 2)
    if isinstance(v, str):
        s = v.strip()
        if s.upper() in {"PERMANENT ACCOUNT NUMBER", "PAN CARD", "PAN"}:
            return "PAN"
        return s
    return v


from app import rules_engine as re_mod  # noqa: E402

_orig = re_mod._transform


def _transform(value: str, transform: str | None):
    if transform == "id_type_norm":
        u = (value or "").upper()
        if "PAN" in u or "PERMANENT" in u:
            return "PAN"
        if "AADHAAR" in u:
            return "Aadhaar"
        return value.strip()
    return _orig(value, transform)


re_mod._transform = _transform


def f1_for_header(pred: dict, gold: dict) -> tuple[float, int, int, int]:
    keys = sorted(set(gold.keys()) | set(pred.keys()))
    tp = fp = fn = 0
    for k in keys:
        g = gold.get(k)
        p = pred.get(k)
        if g is None and p is None:
            continue
        if g is None:
            fp += 1
            continue
        if p is None:
            fn += 1
            continue
        if _norm(p) == _norm(g):
            tp += 1
        else:
            fp += 1
            fn += 1
    prec = tp / (tp + fp) if (tp + fp) else 0.0
    rec = tp / (tp + fn) if (tp + fn) else 0.0
    f1 = 2 * prec * rec / (prec + rec) if (prec + rec) else 0.0
    return f1, tp, fp, fn


def line_item_f1(pred_items: list, gold_items: list) -> float:
    if not gold_items:
        return 1.0 if not pred_items else 0.0
    gold_keys = {
        (str(i.get("description", "")).strip().lower(), _norm(i.get("qty")), _norm(i.get("amount")))
        for i in gold_items
    }
    pred_keys = {
        (str(i.get("description", "")).strip().lower(), _norm(i.get("qty")), _norm(i.get("amount")))
        for i in pred_items
    }
    tp = len(gold_keys & pred_keys)
    fp = len(pred_keys - gold_keys)
    fn = len(gold_keys - pred_keys)
    prec = tp / (tp + fp) if (tp + fp) else 0.0
    rec = tp / (tp + fn) if (tp + fn) else 0.0
    return 2 * prec * rec / (prec + rec) if (prec + rec) else 0.0


def main() -> int:
    manifest = json.loads((SAMPLES / "manifest.json").read_text())
    header_f1s: list[float] = []
    line_f1s: list[float] = []
    doc_ok = 0
    doc_n = 0
    gaps: list[str] = []

    print("Nunexa golden-set metrics (BRD §12 / Phase 4)\n")
    for case in manifest["cases"]:
        text = (SAMPLES / case["file"]).read_text()
        expected = json.loads((SAMPLES / case["expected"]).read_text())
        profile = case["rules_profile"]
        rules = RULES[profile]
        required = list(expected["header"].keys())
        hit = apply_rules(text, rules, required_fields=required) or {}
        hit.pop("_confidence", None)
        f1, tp, fp, fn = f1_for_header(hit, expected["header"])
        header_f1s.append(f1)

        # Production classifier (family)
        guessed = guess_doc_family(text)
        doc_n += 1
        if guessed == expected["doc_type"]:
            doc_ok += 1
        else:
            gaps.append(f"{case['id']}: doc_type guessed={guessed} expected={expected['doc_type']}")

        li_f1 = None
        if expected.get("line_items"):
            pred_li = extract_line_items(text)
            li_f1 = line_item_f1(pred_li, expected["line_items"])
            line_f1s.append(li_f1)

        li_part = f" lineF1={li_f1:.3f}" if li_f1 is not None else ""
        print(f"  {case['id']}: header F1={f1:.3f} (tp={tp} fp={fp} fn={fn}) doc={guessed}{li_part}")
        if f1 < 0.9 and profile == "invoice":
            gaps.append(f"{case['id']}: header F1 {f1:.3f} < 0.90 — tune rules / OCR")

    gst_f1s = []
    for case, f1 in zip(manifest["cases"], header_f1s):
        if case["rules_profile"] == "invoice":
            gst_f1s.append(f1)
    gst_header_f1 = sum(gst_f1s) / len(gst_f1s) if gst_f1s else 0.0
    doc_acc = doc_ok / doc_n if doc_n else 0.0
    mean_header = sum(header_f1s) / len(header_f1s) if header_f1s else 0.0
    mean_line = sum(line_f1s) / len(line_f1s) if line_f1s else None

    print("\nSummary")
    print(f"  GST header F1:        {gst_header_f1:.3f}  (target ≥ {TARGETS['gst_header_f1']})")
    print(f"  Mean header F1:       {mean_header:.3f}")
    print(f"  Doc-type accuracy:    {doc_acc:.3f}  (target ≥ {TARGETS['doc_type_accuracy']})")
    if mean_line is not None:
        print(f"  GST line-item F1:     {mean_line:.3f}  (heuristic; small fixture set)")
    else:
        print("  GST line-item F1:     n/a")
        gaps.append("GST line-item F1: not measured — no line_items in expected fixtures")

    ok = gst_header_f1 >= TARGETS["gst_header_f1"] and doc_acc >= TARGETS["doc_type_accuracy"]
    print("\nGaps / fix plan:")
    for g in gaps:
        print(f"  - {g}")
    if not gaps:
        print("  (none)")
    print("\n" + ("OK: metrics meet BRD header/doc-type targets" if ok else "WARN: some targets missed — see gaps"))
    print("Note: fixture set is small — do not treat scores as calibrated population accuracy.")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
