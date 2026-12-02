"""Worker shared storage & cleanup tests (Local + S3/R2 SigV4 HTTP mock)."""

from __future__ import annotations

import os
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import patch

WORKER_ROOT = Path(__file__).resolve().parents[1]
if str(WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKER_ROOT))

from app import storage  # noqa: E402


def _start_s3_mock():
    objects: dict[str, tuple[bytes, str]] = {}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def do_PUT(self):
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length)
            key = self.path.lstrip("/")
            objects[key] = (body, self.headers.get("Content-Type") or "application/octet-stream")
            self.send_response(200)
            self.send_header("ETag", '"py-mock"')
            self.end_headers()

        def do_HEAD(self):
            key = self.path.lstrip("/")
            hit = objects.get(key)
            if not hit:
                self.send_response(404)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Length", str(len(hit[0])))
            self.send_header("Content-Type", hit[1])
            self.end_headers()

        def do_GET(self):
            key = self.path.lstrip("/")
            hit = objects.get(key)
            if not hit:
                self.send_response(404)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Length", str(len(hit[0])))
            self.send_header("Content-Type", hit[1])
            self.end_headers()
            self.wfile.write(hit[0])

        def do_DELETE(self):
            key = self.path.lstrip("/")
            existed = key in objects
            objects.pop(key, None)
            self.send_response(204 if existed else 404)
            self.end_headers()

    server = HTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, objects


class WorkerStorageTests(unittest.TestCase):
    def setUp(self) -> None:
        self._env = os.environ.copy()
        self._tmp = tempfile.TemporaryDirectory(prefix="nunexa_w_storage_")
        os.environ["LOCAL_UPLOAD_DIR"] = self._tmp.name
        os.environ["STORAGE_PROVIDER"] = "local"

    def tearDown(self) -> None:
        os.environ.clear()
        os.environ.update(self._env)
        self._tmp.cleanup()

    def test_local_provider_and_temp_cleanup_even_on_exception(self) -> None:
        local = storage.LocalStorageProvider()
        key = "uploads/org_1/job_1/sample.pdf"
        payload = b"%PDF-1.4\nworker local test\n%%EOF\n"
        local.put_bytes(key, payload, "application/pdf")
        self.assertTrue(local.exists(key))

        seen_tmp: Path | None = None
        with self.assertRaises(RuntimeError):
            with storage.open_storage_temp_file(key, "sample.pdf") as tmp_path:
                seen_tmp = tmp_path
                self.assertTrue(tmp_path.is_file())
                self.assertEqual(tmp_path.read_bytes(), payload)
                raise RuntimeError("boom during parse")

        assert seen_tmp is not None
        self.assertFalse(seen_tmp.exists())
        self.assertFalse(seen_tmp.parent.exists())

        self.assertTrue(storage.delete_storage_object(key))
        self.assertFalse(local.exists(key))
        with self.assertRaises(storage.InvalidStorageKeyError):
            local.resolve_path("../escape.pdf")

    def test_s3_provider_streaming_legacy_fallback_and_missing_object(self) -> None:
        server, objects = _start_s3_mock()
        endpoint = f"http://127.0.0.1:{server.server_port}"
        try:
            os.environ["STORAGE_PROVIDER"] = "r2"
            os.environ["STORAGE_BUCKET"] = "nunexa-docs"
            os.environ["STORAGE_ENDPOINT"] = endpoint
            os.environ["STORAGE_ACCESS_KEY_ID"] = "AKIA"
            os.environ["STORAGE_SECRET_ACCESS_KEY"] = "SECRET"
            os.environ["STORAGE_FORCE_PATH_STYLE"] = "true"

            # Force built-in SigV4 HTTP client path so test exercises real HTTP streaming
            with patch.object(storage, "_HAS_BOTO3", False):
                provider = storage.get_storage_provider()
                self.assertEqual(provider.kind, "r2")

                cloud_key = "uploads/org_a/job_c/camera_receipt.jpg"
                cloud_bytes = b"\xff\xd8\xff\xe0MOCKJPEG"
                provider.put_bytes(cloud_key, cloud_bytes, "image/jpeg")
                self.assertIn("nunexa-docs/" + cloud_key, objects)
                self.assertTrue(provider.exists(cloud_key))

                with storage.open_storage_temp_file(cloud_key) as tmp_file:
                    self.assertEqual(tmp_file.name, "camera_receipt.jpg")
                    self.assertEqual(tmp_file.read_bytes(), cloud_bytes)
                self.assertFalse(tmp_file.exists())

                # Legacy local fallback when object not yet migrated to S3
                legacy_key = "job_legacy/old.pdf"
                storage.LocalStorageProvider().put_bytes(legacy_key, b"%PDF-1.4\nlegacy\n", "application/pdf")
                with storage.open_storage_temp_file(legacy_key) as leg_tmp:
                    self.assertEqual(leg_tmp.read_bytes(), b"%PDF-1.4\nlegacy\n")

                # Missing object anywhere raises StorageObjectNotFoundError
                with self.assertRaises(storage.StorageObjectNotFoundError):
                    with storage.open_storage_temp_file("uploads/org_a/missing/doc.pdf"):
                        pass

                # Delete deletes both cloud and legacy copies
                self.assertTrue(storage.delete_storage_object(cloud_key))
                self.assertFalse(provider.exists(cloud_key))
                self.assertTrue(storage.delete_storage_object(legacy_key))
                self.assertFalse(storage.LocalStorageProvider().exists(legacy_key))
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
