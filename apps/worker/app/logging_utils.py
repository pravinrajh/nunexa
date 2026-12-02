"""Structured logging & secret-redaction helpers for Nunexa Python worker."""

from __future__ import annotations

import json
import logging
import os
import re
from datetime import datetime, timezone
from typing import Any

_SCRUB_PATTERNS = [
    (
        re.compile(r"((?:postgres(?:ql)?|rediss?|amqp|https?):\/\/)([^:/\s@]+):([^@\s]+)@", re.IGNORECASE),
        r"\1[REDACTED]:[REDACTED]@",
    ),
    (re.compile(r"\bBearer\s+[A-Za-z0-9._~+/=-]+", re.IGNORECASE), "Bearer [REDACTED]"),
    (re.compile(r"\bnx_live_[A-Za-z0-9_-]+"), "nx_live_[REDACTED]"),
    (re.compile(r"\bwhsec_[A-Za-z0-9_-]+"), "whsec_[REDACTED]"),
    (re.compile(r"\brzp_(?:live|test)_[A-Za-z0-9]+"), "rzp_[REDACTED]"),
    (re.compile(r"\bAKIA[0-9A-Z]{16}\b"), "AKIA[REDACTED]"),
]


def scrub_sensitive_text(text: str) -> str:
    out = str(text)
    for pat, repl in _SCRUB_PATTERNS:
        out = pat.sub(repl, out)
    if len(out) > 1000:
        out = out[:1000] + "...[truncated]"
    return out


class SafeStructuredFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        msg = scrub_sensitive_text(record.getMessage())
        payload: dict[str, Any] = {
            "ts": datetime.now(timezone.utc).isoformat(),
            "level": record.levelname.lower(),
            "service": "nunexa-worker",
            "logger": record.name,
            "msg": msg,
        }
        for attr in ("request_id", "job_id", "error_category"):
            val = getattr(record, attr, None)
            if val:
                payload[attr] = val
        if record.exc_info:
            include_trace = (
                os.environ.get("LOG_STACKS", "").strip().lower() == "true"
                or os.environ.get("NODE_ENV", "").strip().lower() != "production"
            )
            exc_type = record.exc_info[0].__name__ if record.exc_info[0] else "Error"
            payload["error_type"] = exc_type
            if include_trace:
                payload["traceback"] = scrub_sensitive_text(self.formatException(record.exc_info))
        return json.dumps(payload)


def configure_worker_logging() -> None:
    level_name = os.environ.get("LOG_LEVEL", "INFO").strip().upper()
    level = getattr(logging, level_name, logging.INFO)
    root = logging.getLogger("nunexa")
    root.setLevel(level)
    if not root.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(SafeStructuredFormatter())
        root.addHandler(handler)
        root.propagate = False
