"""Notify web app to reconcile/commit/release quota + deliver signed webhooks."""

from __future__ import annotations

import json
import logging
import os
import urllib.error
import urllib.request
from typing import Any

from .security import get_internal_secret

log = logging.getLogger("nunexa.worker.notify")


def notify_job_event(
    job_id: str,
    event: str,
    request_id: str | None = None,
) -> dict[str, Any] | None:
    base = os.environ.get("WEB_URL") or os.environ.get("NEXTAUTH_URL") or "http://localhost:3000"
    secret = get_internal_secret()
    if not secret:
        log.error(
            "INTERNAL_JOB_EVENT_SECRET is not configured; skipping job event %s for %s",
            event,
            job_id,
            extra={"job_id": job_id, "request_id": request_id},
        )
        return None

    url = base.rstrip("/") + "/api/internal/job-events"
    body = json.dumps({"job_id": job_id, "event": event}).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "X-Internal-Secret": secret,
    }
    if request_id:
        headers["X-Request-Id"] = request_id

    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers=headers,
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            log.info(
                "notified job=%s event=%s status=%s",
                job_id,
                event,
                resp.status,
                extra={"job_id": job_id, "request_id": request_id},
            )
            raw = resp.read() if hasattr(resp, "read") else b""
            if raw:
                try:
                    parsed = json.loads(raw)
                    if isinstance(parsed, dict):
                        return parsed
                except json.JSONDecodeError:
                    pass
            return {"ok": True}
    except urllib.error.HTTPError as e:
        log.warning(
            "notify failed job=%s event=%s http=%s",
            job_id,
            event,
            e.code,
            extra={"job_id": job_id, "request_id": request_id, "error_category": "notify_http"},
        )
        return None
    except Exception:  # noqa: BLE001
        log.warning(
            "notify failed job=%s event=%s",
            job_id,
            event,
            exc_info=True,
            extra={"job_id": job_id, "request_id": request_id, "error_category": "notify_transport"},
        )
        return None
