from __future__ import annotations

import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

WORKER_ROOT = Path(__file__).resolve().parents[1]
if str(WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKER_ROOT))


def _ensure_optional_stubs() -> None:
    if "dotenv" not in sys.modules:
        dotenv_mod = types.ModuleType("dotenv")
        dotenv_mod.load_dotenv = lambda *a, **kw: None  # type: ignore[attr-defined]
        sys.modules["dotenv"] = dotenv_mod
    if "psycopg" not in sys.modules:
        psycopg_mod = types.ModuleType("psycopg")
        psycopg_mod.connect = lambda *a, **kw: None  # type: ignore[attr-defined]
        rows_mod = types.ModuleType("psycopg.rows")
        rows_mod.dict_row = object()  # type: ignore[attr-defined]
        sys.modules["psycopg"] = psycopg_mod
        sys.modules["psycopg.rows"] = rows_mod
    if "fitz" not in sys.modules:
        fitz_mod = types.ModuleType("fitz")
        fitz_mod.open = lambda *a, **kw: None  # type: ignore[attr-defined]
        sys.modules["fitz"] = fitz_mod
    if "pytesseract" not in sys.modules:
        sys.modules["pytesseract"] = types.ModuleType("pytesseract")
    if "PIL" not in sys.modules:
        pil_mod = types.ModuleType("PIL")
        pil_img = types.ModuleType("PIL.Image")
        pil_mod.Image = pil_img  # type: ignore[attr-defined]
        sys.modules["PIL"] = pil_mod
        sys.modules["PIL.Image"] = pil_img
    if "fastapi" not in sys.modules:
        fastapi_mod = types.ModuleType("fastapi")

        class _HTTPException(Exception):
            def __init__(self, status_code: int, detail: str = ""):
                super().__init__(detail)
                self.status_code = status_code
                self.detail = detail

        class _BackgroundTasks:
            def __init__(self):
                self.tasks = []

            def add_task(self, fn, *args, **kwargs):
                self.tasks.append((fn, args, kwargs))

        class _FastAPI:
            def __init__(self, *a, **kw):
                pass

            def get(self, *_a, **_kw):
                return lambda fn: fn

            def post(self, *_a, **_kw):
                return lambda fn: fn

        fastapi_mod.BackgroundTasks = _BackgroundTasks  # type: ignore[attr-defined]
        fastapi_mod.FastAPI = _FastAPI  # type: ignore[attr-defined]
        fastapi_mod.Header = lambda default=None, alias=None: default  # type: ignore[attr-defined]
        fastapi_mod.HTTPException = _HTTPException  # type: ignore[attr-defined]
        sys.modules["fastapi"] = fastapi_mod


_ensure_optional_stubs()

from app import main as worker_main  # noqa: E402
from app import pipeline  # noqa: E402
from app.pipeline import PlanLimitExceededError  # noqa: E402


def _write_png_1x1(dest: Path) -> None:
    dest.write_bytes(
        bytes.fromhex(
            "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de"
            "0000000c49444154789c63f8cfc000000301010018dd8db00000000049454e44ae426082"
        )
    )


class Phase3WorkerBillingLifecycleTests(unittest.TestCase):
    def test_explicit_capture_source_never_infers_from_filename(self) -> None:
        # Stub image_preprocess before pipeline imports it so environments without full Pillow still pass.
        img_prep = types.ModuleType("app.image_preprocess")
        img_prep.preprocess_image_bytes = lambda b: (b, {})  # type: ignore[attr-defined]
        img_prep.detect_handwriting_hint = lambda _text: False  # type: ignore[attr-defined]
        sys.modules["app.image_preprocess"] = img_prep

        with tempfile.TemporaryDirectory() as tmp:
            # 1) File named "camera_receipt.png" uploaded via ordinary upload -> image_upload (1 billable page)
            upload_path = Path(tmp) / "camera_receipt.png"
            _write_png_1x1(upload_path)
            with patch.object(
                pipeline, "_ocr_image_bytes", return_value=("Tax Invoice Total 500", "tesseract")
            ):
                res_upload = pipeline.classify_and_parse(
                    upload_path,
                    "image/png",
                    capture_source="upload",
                    max_pages_per_job=10,
                )
            self.assertEqual(res_upload["classification"]["source_type"], "image_upload")
            self.assertEqual(res_upload["page_count"], 1)
            self.assertEqual(res_upload["billable_pages"], 1)

            # 2) File named "IMG_0001.png" captured via mobile camera -> camera_capture (2 billable pages)
            cam_path = Path(tmp) / "IMG_0001.png"
            _write_png_1x1(cam_path)
            with patch.object(
                pipeline, "_ocr_image_bytes", return_value=("Tax Invoice Total 500", "tesseract")
            ):
                res_cam = pipeline.classify_and_parse(
                    cam_path,
                    "image/png",
                    capture_source="camera",
                    max_pages_per_job=10,
                )
            self.assertEqual(res_cam["classification"]["source_type"], "camera_capture")
            self.assertEqual(res_cam["page_count"], 1)
            self.assertEqual(res_cam["billable_pages"], 2)

    def test_max_pages_per_job_enforced_before_ocr(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            pdf_path = Path(tmp) / "many_pages.pdf"
            pdf_path.write_bytes(b"%PDF-1.4\n%%EOF")

            class FakeFitzDoc:
                def __len__(self) -> int:
                    return 12

                def close(self) -> None:
                    pass

            if not hasattr(pipeline.fitz, "open"):
                setattr(pipeline.fitz, "open", lambda *a, **kw: None)

            with patch.object(pipeline.fitz, "open", return_value=FakeFitzDoc()):
                with self.assertRaises(PlanLimitExceededError) as ctx:
                    pipeline.classify_and_parse(
                        pdf_path,
                        "application/pdf",
                        capture_source="upload",
                        max_pages_per_job=5,
                    )
            self.assertEqual(ctx.exception.code, "MAX_PAGES_PER_JOB_EXCEEDED")

    def test_transient_worker_failure_retains_reservation_while_terminal_failure_releases(self) -> None:
        updates = []
        events_sent = []

        def fake_update_job(job_id, **fields):
            updates.append((job_id, fields))

        def fake_notify(job_id, event, request_id=None):
            events_sent.append((job_id, event))
            return {"ok": True}

        # 1) Transient TimeoutError -> requeues job (`queued`), increments `attemptCount`, DOES NOT emit `extraction.failed`!
        job_retry = {
            "id": "job_retry_1",
            "storageKey": "uploads/org_1/job_retry_1/doc.png",
            "mimeType": "image/png",
            "organizationId": "org_1",
            "guestSessionId": None,
            "captureSource": "upload",
            "attemptCount": 0,
            "maxAttempts": 3,
        }
        with (
            patch.object(worker_main.db, "update_job", side_effect=fake_update_job),
            patch.object(worker_main, "_load_job_plan_limits", return_value=(10, 1.5)),
            patch.object(worker_main, "process_job_record", side_effect=TimeoutError("OCR timed out")),
            patch.object(worker_main, "notify_job_event", side_effect=fake_notify),
        ):
            worker_main._process_parse(job_retry, request_id="req_1")

        self.assertEqual(events_sent, [])
        last_job_id, last_fields = updates[-1]
        self.assertEqual(last_job_id, "job_retry_1")
        self.assertEqual(last_fields["status"], "queued")
        self.assertEqual(last_fields["stage"], "retrying")
        self.assertEqual(last_fields["attemptCount"], 1)

        # 2) Terminal failure (attemptCount reaches maxAttempts or non-retryable ValueError) -> marks `failed` & emits `extraction.failed`!
        job_term = {
            "id": "job_term_1",
            "storageKey": "uploads/org_1/job_term_1/doc.png",
            "mimeType": "image/png",
            "organizationId": "org_1",
            "guestSessionId": None,
            "captureSource": "upload",
            "attemptCount": 2,
            "maxAttempts": 3,
        }
        with (
            patch.object(worker_main.db, "update_job", side_effect=fake_update_job),
            patch.object(worker_main, "_load_job_plan_limits", return_value=(10, 1.5)),
            patch.object(worker_main, "_delete_original", return_value=None),
            patch.object(worker_main, "process_job_record", side_effect=ValueError("Corrupt PDF stream")),
            patch.object(worker_main, "notify_job_event", side_effect=fake_notify),
        ):
            worker_main._process_parse(job_term, request_id="req_2")

        self.assertEqual(events_sent, [("job_term_1", "extraction.failed")])
        term_job_id, term_fields = updates[-1]
        self.assertEqual(term_job_id, "job_term_1")
        self.assertEqual(term_fields["status"], "failed")


if __name__ == "__main__":
    unittest.main()
