"""Worker internal authentication & notification security regression tests."""

from __future__ import annotations

import os
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import patch

WORKER_ROOT = Path(__file__).resolve().parents[1]
if str(WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKER_ROOT))

from app import notify, security  # noqa: E402


def _import_main_with_stubs():
    """Import app.main even in environments lacking fastapi/dotenv/psycopg packages."""
    if "app.main" in sys.modules:
        return sys.modules["app.main"]

    try:
        from app import main  # type: ignore
        return main
    except ModuleNotFoundError:
        dotenv_mod = types.ModuleType("dotenv")
        dotenv_mod.load_dotenv = lambda *a, **kw: None
        sys.modules.setdefault("dotenv", dotenv_mod)

        psycopg_mod = types.ModuleType("psycopg")
        psycopg_mod.connect = lambda *a, **kw: None
        rows_mod = types.ModuleType("psycopg.rows")
        rows_mod.dict_row = object()
        sys.modules.setdefault("psycopg", psycopg_mod)
        sys.modules.setdefault("psycopg.rows", rows_mod)
        sys.modules.setdefault("fitz", types.ModuleType("fitz"))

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

        fastapi_mod.BackgroundTasks = _BackgroundTasks
        fastapi_mod.FastAPI = _FastAPI
        fastapi_mod.Header = lambda default=None, alias=None: default
        fastapi_mod.HTTPException = _HTTPException
        sys.modules.setdefault("fastapi", fastapi_mod)

        from app import main  # type: ignore
        return main


class WorkerSecurityTests(unittest.TestCase):
    def setUp(self) -> None:
        self._env = os.environ.copy()
        os.environ.pop("INTERNAL_JOB_EVENT_SECRET", None)
        os.environ.pop("INTERNAL_SERVICE_SECRET", None)
        os.environ.pop("NEXTAUTH_SECRET", None)

    def tearDown(self) -> None:
        os.environ.clear()
        os.environ.update(self._env)

    def test_get_internal_secret_never_falls_back_to_nextauth_secret(self) -> None:
        os.environ["NEXTAUTH_SECRET"] = "web-session-secret"
        self.assertIsNone(security.get_internal_secret())

        os.environ["INTERNAL_JOB_EVENT_SECRET"] = "worker-secret-abc"
        self.assertEqual(security.get_internal_secret(), "worker-secret-abc")

    def test_verify_internal_secret_constant_time(self) -> None:
        self.assertTrue(security.verify_internal_secret("s3cr3t", "s3cr3t"))
        self.assertFalse(security.verify_internal_secret("s3cr3t", "s3cr3t2"))
        self.assertFalse(security.verify_internal_secret("s3cr3t", ""))
        self.assertFalse(security.verify_internal_secret(None, "s3cr3t"))
        self.assertFalse(security.verify_internal_secret("s3cr3t", None))

    def test_notify_skips_when_dedicated_secret_missing(self) -> None:
        os.environ["NEXTAUTH_SECRET"] = "web-session-secret"
        with patch("app.notify.urllib.request.urlopen") as mock_open:
            notify.notify_job_event("job_1", "extraction.completed")
            mock_open.assert_not_called()

    def test_notify_sends_dedicated_secret_header(self) -> None:
        os.environ["NEXTAUTH_SECRET"] = "web-session-secret"
        os.environ["INTERNAL_JOB_EVENT_SECRET"] = "dedicated-worker-secret"

        class _Resp:
            status = 200

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        with patch("app.notify.urllib.request.urlopen", return_value=_Resp()) as mock_open:
            notify.notify_job_event("job_1", "extraction.completed")
            mock_open.assert_called_once()
            req = mock_open.call_args[0][0]
            self.assertEqual(req.get_header("X-internal-secret"), "dedicated-worker-secret")

    def test_process_job_auth_and_health_sanitization(self) -> None:
        main = _import_main_with_stubs()
        os.environ["LOCAL_UPLOAD_DIR"] = "/var/secret/uploads"
        health = main.health()
        self.assertNotIn("upload_dir", health)

        bg = sys.modules["fastapi"].BackgroundTasks()

        # 1) Unconfigured -> 503 even if NEXTAUTH_SECRET is set
        os.environ["NEXTAUTH_SECRET"] = "web-session-secret"
        with self.assertRaises(Exception) as ctx_503:
            main.process_job("job_1", bg, x_internal_secret="web-session-secret")
        self.assertEqual(getattr(ctx_503.exception, "status_code", None), 503)

        # 2) Configured, missing or wrong or NEXTAUTH_SECRET -> 401
        os.environ["INTERNAL_JOB_EVENT_SECRET"] = "dedicated-worker-secret"
        for bad in (None, "", "wrong", "web-session-secret"):
            with self.assertRaises(Exception) as ctx_401:
                main.process_job("job_1", bg, x_internal_secret=bad)
            self.assertEqual(getattr(ctx_401.exception, "status_code", None), 401)

        # 3) Valid dedicated secret -> accepted
        with patch.object(main.db, "fetch_job", return_value={"id": "job_1", "status": "queued"}):
            res = main.process_job("job_1", bg, x_internal_secret="dedicated-worker-secret")
            self.assertEqual(res["accepted"], True)
            self.assertEqual(len(bg.tasks), 1)


if __name__ == "__main__":
    unittest.main()
