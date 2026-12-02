"""Worker guest isolation tests (no DocumentMemory sharing when organization_id is None)."""

from __future__ import annotations

import asyncio
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import patch

WORKER_ROOT = Path(__file__).resolve().parents[1]
if str(WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKER_ROOT))


def _import_extract_with_stubs():
    if "app.extract" in sys.modules:
        return sys.modules["app.extract"]
    psycopg_mod = types.ModuleType("psycopg")
    psycopg_mod.connect = lambda *a, **kw: None
    rows_mod = types.ModuleType("psycopg.rows")
    rows_mod.dict_row = object()
    sys.modules.setdefault("psycopg", psycopg_mod)
    sys.modules.setdefault("psycopg.rows", rows_mod)
    from app import extract  # type: ignore

    return extract


class WorkerGuestIsolationTests(unittest.TestCase):
    def test_guest_extraction_skips_document_memory_lookup_and_upsert(self) -> None:
        extract = _import_extract_with_stubs()
        sample_text = "Page 1\nInvoice No: INV-GUEST-1\nTotal Amount: 1500.00\n"
        fields = [{"name": "invoice_number", "type": "string", "required": True}]
        with patch.object(extract.doc_memory, "lookup_memory") as mock_lookup, patch.object(
            extract.doc_memory, "upsert_memory"
        ) as mock_upsert:
            res = asyncio.run(
                extract.run_extraction(
                    sample_text,
                    fields,
                    organization_id=None,
                    template_id=None,
                )
            )
        mock_lookup.assert_not_called()
        mock_upsert.assert_not_called()
        self.assertIn("extracted", res)


if __name__ == "__main__":
    unittest.main()
