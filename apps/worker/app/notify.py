"""Notify web app to record usage + deliver signed webhooks."""

from __future__ import annotations

import json
import logging
import os
import urllib.error
import urllib.request

log = logging.getLogger("nunexa.worker.notify")


def notify_job_event(job_id: str, event: str) -> None:
    base = os.environ.get("WEB_URL") or os.environ.get("NEXTAUTH_URL") or "http://localhost:3000"
    secret = os.environ.get("INTERNAL_JOB_EVENT_SECRET") or os.environ.get("NEXTAUTH_SECRET") or ""
    url = base.rstrip("/") + "/api/internal/job-events"
    body = json.dumps({"job_id": job_id, "event": event}).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "X-Internal-Secret": secret,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            log.info("notified %s event=%s status=%s", job_id, event, resp.status)
    except urllib.error.HTTPError as e:
        log.warning("notify failed %s event=%s http=%s", job_id, event, e.code)
    except Exception:  # noqa: BLE001
        log.warning("notify failed %s event=%s", job_id, event, exc_info=True)
