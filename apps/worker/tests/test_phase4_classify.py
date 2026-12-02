"""Phase 4 document classification tests."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

WORKER_ROOT = Path(__file__).resolve().parents[1]
ROOT = WORKER_ROOT.parent.parent
if str(WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKER_ROOT))

from app.classify import classify_document_text, guess_doc_family  # noqa: E402


class ClassifyTests(unittest.TestCase):
    def test_gst_invoice(self) -> None:
        text = Path(ROOT / "fixtures/samples/gst_invoice_01.txt").read_text()
        r = classify_document_text(text)
        self.assertEqual(r.doc_family, "invoice")
        self.assertIn(r.doc_type, {"gst_invoice", "invoice_generic"})
        self.assertGreaterEqual(r.confidence, 0.45)
        self.assertTrue(r.evidence)

    def test_po(self) -> None:
        text = Path(ROOT / "fixtures/samples/po_01.txt").read_text()
        r = classify_document_text(text)
        self.assertEqual(r.doc_family, "po")
        self.assertEqual(r.doc_type, "purchase_order")

    def test_kyc_pan(self) -> None:
        text = Path(ROOT / "fixtures/samples/kyc_pan_01.txt").read_text()
        r = classify_document_text(text)
        self.assertEqual(r.doc_family, "kyc")
        self.assertEqual(r.doc_type, "kyc_pan")

    def test_unknown_weak_keyword(self) -> None:
        r = classify_document_text("This note mentions invoice once.")
        # Single weak keyword should not yield high-confidence gst/invoice
        if r.doc_type != "unknown":
            self.assertTrue(r.uncertain or r.confidence < 0.72)

    def test_empty_unknown(self) -> None:
        r = classify_document_text("")
        self.assertEqual(r.doc_type, "unknown")
        self.assertTrue(r.uncertain)

    def test_guess_doc_family_compat(self) -> None:
        text = Path(ROOT / "fixtures/samples/gst_invoice_01.txt").read_text()
        self.assertEqual(guess_doc_family(text), "invoice")


if __name__ == "__main__":
    unittest.main()
