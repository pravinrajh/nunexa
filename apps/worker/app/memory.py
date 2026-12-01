"""Document Memory persistence (fingerprint → rules)."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

from . import db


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
                ORDER BY "successCount" DESC, "lastSeenAt" DESC
                LIMIT 1
                """,
                (fingerprint, organization_id, template_id),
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
        return dict(row) if row else None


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
            SELECT id, "successCount", "failCount" FROM "DocumentMemory"
            WHERE fingerprint = %s AND "organizationId" IS NOT DISTINCT FROM %s
              AND "templateId" IS NOT DISTINCT FROM %s
            LIMIT 1
            """,
            (fingerprint, organization_id, template_id),
        ).fetchone()
        if existing:
            if success:
                conn.execute(
                    """
                    UPDATE "DocumentMemory"
                    SET "rulesJson" = %s, "labelMapJson" = %s, "docType" = %s,
                        "successCount" = "successCount" + 1, "lastSeenAt" = %s
                    WHERE id = %s
                    """,
                    (
                        json.dumps(rules),
                        json.dumps(label_map or {}),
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
                    json.dumps(rules),
                    now,
                    now,
                ),
            )
        conn.commit()
