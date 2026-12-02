"""Document Memory persistence (fingerprint → rules) with safe merge + quarantine."""

from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from typing import Any

from . import db

# Quarantine when failCount is high relative to success (configurable)
MEMORY_FAIL_QUARANTINE = int(os.environ.get("MEMORY_FAIL_QUARANTINE", "5"))
MEMORY_MIN_SUCCESS_RATIO = float(os.environ.get("MEMORY_MIN_SUCCESS_RATIO", "0.4"))


def _parse_rules(raw: Any) -> list[dict[str, Any]]:
    if raw is None:
        return []
    if isinstance(raw, list):
        return [r for r in raw if isinstance(r, dict)]
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            return []
        if isinstance(parsed, list):
            return [r for r in parsed if isinstance(r, dict)]
    return []


def merge_rules(
    existing: list[dict[str, Any]],
    incoming: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """
    Merge by field key. Incomplete incoming learning never deletes an existing
    field rule. Incoming replaces only the same field when it has a valid pattern.
    """
    by_field: dict[str, dict[str, Any]] = {}
    for rule in existing or []:
        field = rule.get("field")
        if field and rule.get("pattern"):
            by_field[str(field)] = dict(rule)

    for rule in incoming or []:
        field = rule.get("field")
        pattern = rule.get("pattern")
        if not field or not pattern:
            continue
        # Validate regex before accepting
        import re

        try:
            re.compile(pattern)
        except re.error:
            continue
        merged = dict(by_field.get(str(field)) or {})
        merged.update(rule)
        merged["field"] = str(field)
        merged["updatedAt"] = datetime.now(timezone.utc).isoformat()
        if "provenance" not in merged:
            merged["provenance"] = rule.get("provenance") or "document_memory"
        by_field[str(field)] = merged

    return list(by_field.values())


def is_quarantined(row: dict[str, Any]) -> bool:
    success = int(row.get("successCount") or 0)
    fail = int(row.get("failCount") or 0)
    if fail < MEMORY_FAIL_QUARANTINE:
        return False
    total = success + fail
    if total <= 0:
        return True
    ratio = success / total
    return ratio < MEMORY_MIN_SUCCESS_RATIO


def lookup_memory(
    organization_id: str | None,
    fingerprint: str,
    template_id: str | None = None,
) -> dict[str, Any] | None:
    with db.connect() as conn:
        if template_id:
            row = conn.execute(
                """
                SELECT * FROM "DocumentMemory"
                WHERE fingerprint = %s AND "organizationId" IS NOT DISTINCT FROM %s
                  AND ("templateId" IS NOT DISTINCT FROM %s OR "templateId" IS NULL)
                ORDER BY
                  CASE WHEN "templateId" IS NOT DISTINCT FROM %s THEN 0 ELSE 1 END,
                  "successCount" DESC, "lastSeenAt" DESC
                LIMIT 1
                """,
                (fingerprint, organization_id, template_id, template_id),
            ).fetchone()
        else:
            row = conn.execute(
                """
                SELECT * FROM "DocumentMemory"
                WHERE fingerprint = %s AND "organizationId" IS NOT DISTINCT FROM %s
                ORDER BY "successCount" DESC, "lastSeenAt" DESC
                LIMIT 1
                """,
                (fingerprint, organization_id),
            ).fetchone()
        if not row:
            return None
        result = dict(row)
        if is_quarantined(result):
            result["_quarantined"] = True
        return result


def record_memory_failure(
    *,
    organization_id: str | None,
    template_id: str | None,
    fingerprint: str,
) -> None:
    """Increment failCount when memory rules were tried but required fields missed."""
    if not organization_id:
        return
    now = datetime.now(timezone.utc)
    with db.connect() as conn:
        existing = conn.execute(
            """
            SELECT id FROM "DocumentMemory"
            WHERE fingerprint = %s AND "organizationId" IS NOT DISTINCT FROM %s
              AND "templateId" IS NOT DISTINCT FROM %s
            LIMIT 1
            """,
            (fingerprint, organization_id, template_id),
        ).fetchone()
        if not existing:
            conn.commit()
            return
        conn.execute(
            """
            UPDATE "DocumentMemory"
            SET "failCount" = "failCount" + 1, "lastSeenAt" = %s
            WHERE id = %s
            """,
            (now, existing["id"]),
        )
        conn.commit()


def upsert_memory(
    *,
    organization_id: str | None,
    template_id: str | None,
    fingerprint: str,
    doc_type: str | None,
    rules: list[dict[str, Any]],
    label_map: dict[str, Any] | None = None,
    success: bool = True,
) -> None:
    now = datetime.now(timezone.utc)
    with db.connect() as conn:
        existing = conn.execute(
            """
            SELECT id, "successCount", "failCount", "rulesJson", "labelMapJson" FROM "DocumentMemory"
            WHERE fingerprint = %s AND "organizationId" IS NOT DISTINCT FROM %s
              AND "templateId" IS NOT DISTINCT FROM %s
            LIMIT 1
            """,
            (fingerprint, organization_id, template_id),
        ).fetchone()
        if existing:
            if success:
                prior = _parse_rules(existing.get("rulesJson"))
                merged = merge_rules(prior, rules or [])
                prior_labels: dict[str, Any] = {}
                try:
                    raw_labels = existing.get("labelMapJson")
                    if isinstance(raw_labels, str):
                        prior_labels = json.loads(raw_labels) or {}
                    elif isinstance(raw_labels, dict):
                        prior_labels = raw_labels
                except json.JSONDecodeError:
                    prior_labels = {}
                labels = {**prior_labels, **(label_map or {})}
                conn.execute(
                    """
                    UPDATE "DocumentMemory"
                    SET "rulesJson" = %s, "labelMapJson" = %s, "docType" = COALESCE(%s, "docType"),
                        "successCount" = "successCount" + 1, "lastSeenAt" = %s
                    WHERE id = %s
                    """,
                    (
                        json.dumps(merged),
                        json.dumps(labels),
                        doc_type,
                        now,
                        existing["id"],
                    ),
                )
            else:
                conn.execute(
                    """
                    UPDATE "DocumentMemory"
                    SET "failCount" = "failCount" + 1, "lastSeenAt" = %s
                    WHERE id = %s
                    """,
                    (now, existing["id"]),
                )
        elif success and rules:
            import secrets

            mid = "cmem" + secrets.token_hex(10)
            stamped = []
            for r in rules:
                rr = dict(r)
                rr.setdefault("provenance", "document_memory")
                rr.setdefault("createdAt", now.isoformat())
                stamped.append(rr)
            conn.execute(
                """
                INSERT INTO "DocumentMemory"
                  (id, "organizationId", "templateId", fingerprint, "docType", "labelMapJson", "rulesJson",
                   "successCount", "failCount", "lastSeenAt", "createdAt")
                VALUES (%s, %s, %s, %s, %s, %s, %s, 1, 0, %s, %s)
                """,
                (
                    mid,
                    organization_id,
                    template_id,
                    fingerprint,
                    doc_type,
                    json.dumps(label_map or {}),
                    json.dumps(stamped),
                    now,
                    now,
                ),
            )
        conn.commit()
