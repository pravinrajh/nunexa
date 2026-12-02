#!/usr/bin/env python3
"""P3 smoke: fingerprint + rules engine skip LLM on sample GST text."""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "worker"))

from app.fingerprint import compute_fingerprint  # noqa: E402
from app.rules_engine import apply_rules, generate_rules_from_extraction  # noqa: E402

SAMPLE = (ROOT / "fixtures" / "samples" / "sample_gst_invoice.txt").read_text()

STARTER = [
    {
        "field": "invoice_number",
        "pattern": r"(?:Invoice\s*(?:No|Number|#)|Tax\s*Invoice\s*No)\s*[:\-]?\s*([A-Za-z0-9\-/]+)",
        "group": 1,
    },
    {
        "field": "invoice_date",
        "pattern": r"(?:Invoice\s*Date|Date)\s*[:\-]?\s*(\d{1,2}[\-/]\d{1,2}[\-/]\d{2,4})",
        "group": 1,
    },
    {
        "field": "gstin",
        "pattern": r"(?:GSTIN|GST\s*No)\s*[:\-]?\s*([0-9A-Z]{15})",
        "group": 1,
    },
    {
        "field": "total_amount",
        "pattern": r"(?:Grand\s*Total|Total\s*Amount|Amount\s*Payable)\s*[:\-]?\s*[₹Rs\.]*\s*([\d,]+(?:\.\d+)?)",
        "group": 1,
        "transform": "remove_commas",
    },
]


def main() -> int:
    fp = compute_fingerprint(SAMPLE)
    print("fingerprint:", fp)

    required = ["invoice_number", "invoice_date", "total_amount"]
    hit = apply_rules(SAMPLE, STARTER, required_fields=required)
    if not hit:
        print("FAIL: starter rules did not extract required fields")
        return 1

    conf = hit.pop("_confidence", {})
    print("rules_hit:", json.dumps(hit, indent=2))
    print("confidence:", conf)

    # Simulate LLM success → auto rules → second pass
    llmish = {
        "invoice_number": "INV-2024-0042",
        "invoice_date": "15/03/2024",
        "gstin": "29AAAAA0000A1ZY",
        "total_amount": "17700.00",
        "vendor_name": "Acme Traders Pvt Ltd",
    }
    learned = generate_rules_from_extraction(SAMPLE, llmish)
    print("learned_rules:", len(learned))
    if not learned:
        print("WARN: no rules learned from extraction (non-fatal)")

    again = apply_rules(SAMPLE, learned or STARTER, required_fields=["invoice_number"])
    if not again:
        print("FAIL: learned/starter rules failed second pass")
        return 1

    print("OK: T3 rules path can skip LLM for sample GST invoice")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
