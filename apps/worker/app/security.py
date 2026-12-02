"""Internal service-to-service authentication helpers for the Nunexa worker."""

from __future__ import annotations

import hashlib
import hmac
import os


def get_internal_secret() -> str | None:
    """Return dedicated internal secret without ever falling back to NEXTAUTH_SECRET."""
    raw = os.environ.get("INTERNAL_JOB_EVENT_SECRET") or os.environ.get("INTERNAL_SERVICE_SECRET")
    if not raw:
        return None
    trimmed = raw.strip()
    return trimmed if trimmed else None


def verify_internal_secret(expected: str | None, provided: str | None) -> bool:
    """Constant-time verification over SHA-256 digests so secret length never leaks."""
    if not expected or not provided:
        return False
    expected_digest = hashlib.sha256(expected.encode("utf-8")).digest()
    provided_digest = hashlib.sha256(provided.encode("utf-8")).digest()
    return hmac.compare_digest(expected_digest, provided_digest)
