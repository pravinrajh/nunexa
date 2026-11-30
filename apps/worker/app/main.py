"""
Nunexa worker — P1: classify + Pass-A parse (no AI).
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

from dotenv import load_dotenv
from fastapi import BackgroundTasks, FastAPI, HTTPException

# Load env from nunexa/.env then apps/web/.env
_ROOT = Path(__file__).resolve().parents[3]
load_dotenv(_ROOT / ".env")
load_dotenv(_ROOT / "apps" / "web" / ".env", override=False)

from . import db  # noqa: E402
from .pipeline import process_job_record  # noqa: E402

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("nunexa.worker")


def _process_claimed(job: dict) -> None:
    job_id = job["id"]
    try:
        db.update_job(job_id, stage="parsing")
        result = process_job_record(job)
        db.update_job(
            job_id,
            status="completed",
            stage="preview_ready",
            classificationJson=json.dumps(result["classification"]),
            previewMarkdown=result["preview_markdown"],
            pageCount=result["page_count"],
            billablePages=result["billable_pages"],
            ocrEngine=result["ocr_engine"],
            totalProcessingMs=result["total_processing_ms"],
            completedAt=datetime.now(timezone.utc),
            errorMessage=None,
            errorCode=None,
        )
        log.info("job %s completed in %sms", job_id, result["total_processing_ms"])
    except Exception as e:  # noqa: BLE001
        log.exception("job %s failed", job_id)
        db.update_job(
            job_id,
            status="failed",
            stage="failed",
            errorCode="PROCESSING_FAILED",
            errorMessage=str(e)[:500],
            completedAt=datetime.now(timezone.utc),
        )


def _run_job(job_id: str) -> None:
    job = db.claim_job(job_id)
    if not job:
        log.info("job %s not claimable (missing or not queued)", job_id)
        return
    _process_claimed(job)


async def _poll_loop(stop: asyncio.Event) -> None:
    log.info("poll loop started")
    while not stop.is_set():
        try:
            claimed = await asyncio.to_thread(db.claim_next_queued)
            if claimed:
                # Already claimed — process without claiming again
                await asyncio.to_thread(_process_claimed, claimed)
            else:
                await asyncio.sleep(2)
        except Exception:  # noqa: BLE001
            log.exception("poll loop error")
            await asyncio.sleep(3)


@asynccontextmanager
async def lifespan(app: FastAPI):
    stop = asyncio.Event()
    task = asyncio.create_task(_poll_loop(stop))
    yield
    stop.set()
    await task


app = FastAPI(title="Nunexa Worker", version="0.2.0", lifespan=lifespan)


@app.get("/health")
def health():
    return {
        "ok": True,
        "service": "nunexa-worker",
        "phase": "P1",
        "upload_dir": os.environ.get("LOCAL_UPLOAD_DIR"),
        "database": bool(os.environ.get("DATABASE_URL")),
    }


@app.post("/jobs/{job_id}/process")
def process_job(job_id: str, background: BackgroundTasks):
    job = db.fetch_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="job not found")
    background.add_task(_run_job, job_id)
    return {"ok": True, "job_id": job_id, "accepted": True}


@app.get("/")
def root():
    return {"product": "Nunexa", "phase": "P1", "docs": "classify + parse"}
