"""Worker structured logging & minimal health endpoint tests."""

from __future__ import annotations

import json
import logging
import sys
import unittest
from pathlib import Path

WORKER_ROOT = Path(__file__).resolve().parents[1]
if str(WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKER_ROOT))

from app.logging_utils import SafeStructuredFormatter, scrub_sensitive_text  # noqa: E402
from tests.test_security import _import_main_with_stubs  # noqa: E402


class WorkerLoggingAndHealthTests(unittest.TestCase):
    def test_scrub_sensitive_text_masks_credentials_and_tokens(self) -> None:
        raw = "error postgres://user:pass@host:5432/db nx_live_abcd_secret whsec_12345 AKIA1234567890ABCDEF"
        clean = scrub_sensitive_text(raw)
        self.assertNotIn("pass", clean)
        self.assertNotIn("nx_live_abcd_secret", clean)
        self.assertNotIn("whsec_12345", clean)
        self.assertNotIn("1234567890ABCDEF", clean)

    def test_structured_formatter_emits_valid_json_with_correlation_fields(self) -> None:
        fmt = SafeStructuredFormatter()
        record = logging.LogRecord(
            name="nunexa.worker",
            level=logging.INFO,
            pathname=__file__,
            lineno=1,
            msg="processed job with Bearer secret_token_xyz",
            args=(),
            exc_info=None,
        )
        record.request_id = "req-abc-123"
        record.job_id = "job_99"
        parsed = json.loads(fmt.format(record))
        self.assertEqual(parsed["service"], "nunexa-worker")
        self.assertEqual(parsed["request_id"], "req-abc-123")
        self.assertEqual(parsed["job_id"], "job_99")
        self.assertNotIn("secret_token_xyz", parsed["msg"])

    def test_worker_health_is_minimal(self) -> None:
        main = _import_main_with_stubs()
        h = main.health()
        self.assertEqual(h, {"ok": True, "service": "nunexa-worker"})
        self.assertNotIn("upload_dir", h)
        self.assertNotIn("gemini", h)
        self.assertNotIn("database", h)
        self.assertNotIn("phase", h)


if __name__ == "__main__":
    unittest.main()
