"""Phase 4 validation, confidence, memory merge, line items."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

WORKER_ROOT = Path(__file__).resolve().parents[1]
if str(WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKER_ROOT))

from app.confidence import build_confidence_map, score_field  # noqa: E402
from app.line_items import extract_line_items  # noqa: E402
from app.memory import merge_rules  # noqa: E402
from app.rules_engine import apply_rules, validate_rule_pattern  # noqa: E402
from app.validation import (  # noqa: E402
    validate_extraction,
    validate_gstin,
    validate_pan,
)


class ValidationTests(unittest.TestCase):
    def test_gstin_format(self) -> None:
        self.assertTrue(validate_gstin("29AAAAA0000A1ZY")["valid"])
        self.assertFalse(validate_gstin("BAD")["valid"])
        self.assertFalse(validate_gstin("29AAAAA0000A1ZY")["officially_verified"])
        bad_check = validate_gstin("29AAAAA0000A1Z5")
        self.assertFalse(bad_check["valid"])
        self.assertEqual(bad_check["code"], "GSTIN_CHECKSUM_INVALID")

    def test_pan_format(self) -> None:
        self.assertTrue(validate_pan("ABCDE1234F")["valid"])
        self.assertFalse(validate_pan("12345")["valid"])

    def test_tax_mismatch_preserves_values(self) -> None:
        extracted = {
            "subtotal": 100.0,
            "cgst": 9.0,
            "sgst": 9.0,
            "tax_amount": 18.0,
            "total_amount": 999.0,  # inconsistent
        }
        report = validate_extraction(extracted)
        self.assertFalse(report["valid"])
        self.assertTrue(any(i["code"] == "TOTAL_MISMATCH" for i in report["issues"]))
        # values unchanged by validation
        self.assertEqual(extracted["total_amount"], 999.0)

    def test_invalid_value_preserved_with_error(self) -> None:
        report = validate_extraction({"gstin": "XX"})
        self.assertFalse(report["valid"])
        self.assertEqual(report["fields"][0]["code"], "GSTIN_FORMAT_INVALID")


class MemoryMergeTests(unittest.TestCase):
    def test_partial_update_preserves_existing_rules(self) -> None:
        existing = [
            {"field": "invoice_number", "pattern": r"Invoice\s*No\s*[:\-]?\s*(\S+)", "group": 1},
            {"field": "gstin", "pattern": r"GSTIN\s*[:\-]?\s*([0-9A-Z]{15})", "group": 1},
        ]
        incoming = [
            {"field": "invoice_number", "pattern": r"Inv\s*#\s*(\S+)", "group": 1},
            # gstin intentionally missing from learning
        ]
        merged = merge_rules(existing, incoming)
        fields = {r["field"] for r in merged}
        self.assertEqual(fields, {"invoice_number", "gstin"})
        inv = next(r for r in merged if r["field"] == "invoice_number")
        self.assertIn("Inv", inv["pattern"])

    def test_invalid_regex_rejected(self) -> None:
        self.assertFalse(validate_rule_pattern("(unclosed"))
        self.assertFalse(validate_rule_pattern(".*+.*+.*+"))
        existing = [{"field": "a", "pattern": r"A\s*(\d+)", "group": 1}]
        merged = merge_rules(existing, [{"field": "b", "pattern": "(unclosed"}])
        self.assertEqual(len(merged), 1)

    def test_template_rules_win_in_apply(self) -> None:
        text = "Invoice No: INV-1\nGSTIN: 29AAAAA0000A1ZY\n"
        rules = [
            {
                "field": "invoice_number",
                "pattern": r"Invoice\s*No\s*[:\-]?\s*(\S+)",
                "group": 1,
                "provenance": "template",
            },
            {
                "field": "gstin",
                "pattern": r"GSTIN\s*[:\-]?\s*([0-9A-Z]{15})",
                "group": 1,
                "provenance": "template",
            },
        ]
        hit = apply_rules(text, rules, required_fields=["invoice_number", "gstin"])
        self.assertIsNotNone(hit)
        assert hit is not None
        self.assertEqual(hit["invoice_number"], "INV-1")


class ConfidenceTests(unittest.TestCase):
    def test_llm_self_score_capped(self) -> None:
        s = score_field(method="llm", llm_self_score=0.99)
        self.assertLessEqual(s["confidence"], 0.85)
        self.assertFalse(s["calibrated"] if "calibrated" in s else True)

    def test_validation_failure_lowers_score(self) -> None:
        ok = score_field(method="rules", validation_ok=True)["confidence"]
        bad = score_field(method="rules", validation_ok=False)["confidence"]
        self.assertLess(bad, ok)

    def test_build_map_not_calibrated(self) -> None:
        conf = build_confidence_map(
            {"invoice_number": "INV-1"},
            method="document_memory",
            validation={"fields": [], "issues": []},
        )
        self.assertFalse(conf["_thresholds"]["calibrated"])


class LineItemTests(unittest.TestCase):
    def test_extract_invoice_rows(self) -> None:
        text = """Description          Qty    Amount
Widget A              2     10,000.00
Widget B              1      5,000.00
Grand Total: 15000
"""
        items = extract_line_items(text)
        self.assertGreaterEqual(len(items), 2)
        descs = {i["description"] for i in items}
        self.assertIn("Widget A", descs)
        self.assertNotIn("Grand Total", " ".join(descs))


if __name__ == "__main__":
    unittest.main()
