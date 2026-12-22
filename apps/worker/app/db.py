"""Postgres access for the worker (same DATABASE_URL as the web app)."""

from __future__ import annotations

import os
from contextlib import contextmanager
from typing import Any, Iterator

import psycopg
from psycopg.rows import dict_row


def database_url() -> str:
    url = (os.environ.get("DATABASE_URL") or "").strip().strip('"').strip("'")
    if not url:
        raise RuntimeError("DATABASE_URL is not set")
    # Prisma may append ?schema=public; psycopg rejects that query key.
    # Keep Cloud SQL socket params such as host=/cloudsql/PROJECT:REGION:INSTANCE.
    if "?" not in url:
        return url
    base, query = url.split("?", 1)
    kept = [
        part
        for part in query.split("&")
        if part and not part.lower().startswith("schema=")
    ]
    return f"{base}?{'&'.join(kept)}" if kept else base


@contextmanager
def connect() -> Iterator[psycopg.Connection]:
    with psycopg.connect(database_url(), row_factory=dict_row) as conn:
        yield conn


def fetch_job(job_id: str) -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute('SELECT * FROM "Job" WHERE id = %s', (job_id,)).fetchone()
        return dict(row) if row else None


def claim_next_queued() -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute(
            """
            UPDATE "Job"
            SET status = 'processing', stage = 'classifying'
            WHERE id = (
              SELECT id FROM "Job"
              WHERE status = 'queued'
                AND "storageKey" IS NOT NULL
                AND "storageKey" <> 'pending'
              ORDER BY "createdAt" ASC
              FOR UPDATE SKIP LOCKED
              LIMIT 1
            )
            RETURNING *
            """
        ).fetchone()
        conn.commit()
        return dict(row) if row else None


def claim_next_extract() -> dict[str, Any] | None:
    with connect() as conn:
        row = conn.execute(
            """
            UPDATE "Job"
            SET status = 'extracting', stage = 'extracting'
            WHERE id = (
              SELECT id FROM "Job"
              WHERE status = 'queued_extract'
              ORDER BY "createdAt" ASC
              FOR UPDATE SKIP LOCKED
              LIMIT 1
            )
            RETURNING *
            """
        ).fetchone()
        conn.commit()
        return dict(row) if row else None


def claim_job(job_id: str, from_status: str = "queued") -> dict[str, Any] | None:
    to_status = "extracting" if from_status == "queued_extract" else "processing"
    to_stage = "extracting" if from_status == "queued_extract" else "classifying"
    with connect() as conn:
        row = conn.execute(
            f"""
            UPDATE "Job"
            SET status = %s, stage = %s
            WHERE id = %s AND status = %s
              AND (
                %s <> 'queued'
                OR ("storageKey" IS NOT NULL AND "storageKey" <> 'pending')
              )
            RETURNING *
            """,
            (to_status, to_stage, job_id, from_status, from_status),
        ).fetchone()
        conn.commit()
        return dict(row) if row else None


def update_job(job_id: str, **fields: Any) -> None:
    if not fields:
        return
    cols = []
    vals: list[Any] = []
    for key, value in fields.items():
        cols.append(f'"{key}" = %s')
        vals.append(value)
    vals.append(job_id)
    sql = f'UPDATE "Job" SET {", ".join(cols)} WHERE id = %s'
    with connect() as conn:
        conn.execute(sql, vals)
        conn.commit()
