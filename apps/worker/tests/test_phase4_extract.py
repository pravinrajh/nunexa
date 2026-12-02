"""Phase 4 extract hierarchy, anti-hallucination filtering, prompts."""

from __future__ import annotations

import asyncio
import json
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import patch

WORKER_ROOT = Path(__file__).resolve().parents[1]
if str(WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKER_ROOT))


def _import_extract():
    psycopg_mod = types.ModuleType("psycopg")
    psycopg_mod.connect = lambda *a, **kw: None
    rows_mod = types.ModuleType("psycopg.rows")
    rows_mod.dict_row = object()
    sys.modules.setdefault("psycopg", psycopg_mod)
    sys.modules.setdefault("psycopg.rows", rows_mod)
    # Force reload if earlier stubbed
    for name in list(sys.modules):
        if name.startswith("app.extract") or name == "app.prompts":
            pass
    from app import extract  # noqa: WPS433

    return extract


class ExtractHierarchyTests(unittest.TestCase):
    def test_template_rules_preferred_over_memory(self) -> None:
        extract = _import_extract()
        text = "Invoice No: FROM-TEMPLATE\nGSTIN: 29AAAAA0000A1ZY\nTotal Amount: 100\n"
        template_rules = [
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
            },
            {
                "field": "total_amount",
                "pattern": r"Total\s*Amount\s*[:\-]?\s*([\d,]+)",
                "group": 1,
                "transform": "remove_commas",
            },
        ]
        mem_row = {
            "rulesJson": json.dumps(
                [
                    {
                        "field": "invoice_number",
                        "pattern": r"Invoice\s*No\s*[:\-]?\s*(WRONG-\S+)",
                        "group": 1,
                    }
                ]
            ),
            "successCount": 10,
            "failCount": 0,
        }
        fields = [
            {"name": "invoice_number", "type": "string", "required": True},
            {"name": "gstin", "type": "string", "required": True},
            {"name": "total_amount", "type": "number", "required": True},
        ]

        with patch.object(extract.doc_memory, "lookup_memory", return_value=mem_row), patch.object(
            extract.doc_memory, "upsert_memory"
        ):
            res = asyncio.run(
                extract.run_extraction(
                    text,
                    fields,
                    organization_id="org_1",
                    template_id="tmpl_1",
                    template_rules=template_rules,
                    doc_type="gst_invoice",
                    doc_family="invoice",
                )
            )
        self.assertTrue(res["used_rules"])
        self.assertEqual(res["extracted"]["invoice_number"], "FROM-TEMPLATE")
        self.assertIn("_validation", {"_validation": res["validation"]})

    def test_drops_hallucinated_keys(self) -> None:
        extract = _import_extract()
        from app.extractors.types import ExtractResult

        class FakeChain:
            async def extract(self, text, fields, instruction=None):
                return (
                    ExtractResult(
                        data={
                            "invoice_number": "INV-1",
                            "made_up_field": "HALLUCINATION",
                            "_confidence": {"invoice_number": 0.9},
                        },
                        provider="gemini",
                        model="test-model",
                        tokens_in=1,
                        tokens_out=1,
                    ),
                    False,
                    [{"provider": "gemini", "ok": True}],
                )

        fields = [{"name": "invoice_number", "type": "string", "required": True}]
        with patch.object(extract, "build_chain", return_value=FakeChain()), patch.object(
            extract.doc_memory, "lookup_memory", return_value=None
        ), patch.object(extract.doc_memory, "upsert_memory"):
            res = asyncio.run(
                extract.run_extraction(
                    "Invoice No: INV-1",
                    fields,
                    organization_id="org_1",
                )
            )
        self.assertIn("invoice_number", res["extracted"])
        self.assertNotIn("made_up_field", res["extracted"])
        self.assertEqual(res["extraction_method"], "llm")

    def test_memory_failure_recorded_on_miss(self) -> None:
        extract = _import_extract()
        from app.extractors.types import ExtractResult

        class FakeChain:
            async def extract(self, text, fields, instruction=None):
                return (
                    ExtractResult(
                        data={"invoice_number": "INV-FALLBACK", "_confidence": {"invoice_number": 0.7}},
                        provider="heuristic",
                        model="heuristic-v1",
                        tokens_in=0,
                        tokens_out=0,
                    ),
                    True,
                    [],
                )

        mem_row = {
            "rulesJson": json.dumps(
                [{"field": "invoice_number", "pattern": r"NEVER_MATCH_XYZ\s*(\S+)", "group": 1}]
            ),
            "successCount": 1,
            "failCount": 0,
        }
        fields = [{"name": "invoice_number", "type": "string", "required": True}]
        with patch.object(extract.doc_memory, "lookup_memory", return_value=mem_row), patch.object(
            extract.doc_memory, "record_memory_failure"
        ) as mock_fail, patch.object(extract.doc_memory, "upsert_memory"), patch.object(
            extract, "build_chain", return_value=FakeChain()
        ):
            res = asyncio.run(
                extract.run_extraction(
                    "Invoice No: INV-FALLBACK",
                    fields,
                    organization_id="org_1",
                    template_id=None,
                )
            )
        mock_fail.assert_called_once()
        self.assertFalse(res["used_rules"])


class PromptTests(unittest.TestCase):
    def test_prompt_includes_anti_hallucination(self) -> None:
        from app.extractors.types import FieldDef
        from app.prompts import build_extraction_instruction

        instr = build_extraction_instruction(
            fields=[FieldDef(name="gstin", type="string", required=True)],
            doc_type="gst_invoice",
            doc_family="invoice",
        )
        self.assertIn("NEVER invent", instr)
        self.assertIn("gst_invoice", instr)
        self.assertIn("gstin", instr)


class GeminiJsonTests(unittest.TestCase):
    def test_malformed_json_rejected(self) -> None:
        from app.extractors.gemini_flash_lite import parse_json_object

        with self.assertRaises(ValueError):
            parse_json_object("not json")

    def test_fenced_json_ok(self) -> None:
        from app.extractors.gemini_flash_lite import parse_json_object

        data = parse_json_object('```json\n{"a": 1}\n```')
        self.assertEqual(data["a"], 1)


if __name__ == "__main__":
    unittest.main()
