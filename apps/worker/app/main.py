"""
Nunexa worker — P2: classify + parse + field detect + Stage 3 extract.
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

_ROOT = Path(__file__).resolve().parents[3]
load_dotenv(_ROOT / ".env")
load_dotenv(_ROOT / "apps" / "web" / ".env", override=False)

from . import db  # noqa: E402
from .detect_fields import detect_fields  # noqa: E402
from .extract import run_extraction  # noqa: E402
from .pipeline import process_job_record, resolve_file, upload_root  # noqa: E402

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("nunexa.worker")


def _delete_original(storage_key: str) -> None:
    try:
        path = resolve_file(storage_key)
        path.unlink(missing_ok=True)
        parent = path.parent
        if parent != upload_root() and parent.exists() and not any(parent.iterdir()):
            parent.rmdir()
    except Exception:  # noqa: BLE001
        log.warning("could not delete original %s", storage_key, exc_info=True)


def _process_parse(job: dict) -> None:
    job_id = job["id"]
    try:
        db.update_job(job_id, stage="parsing")
        result = process_job_record(job)
        detected = detect_fields(result["preview_markdown"])
        db.update_job(
            job_id,
            status="awaiting_selection",
            stage="awaiting_selection",
            classificationJson=json.dumps(result["classification"]),
            previewMarkdown=result["preview_markdown"],
            detectedFieldsJson=json.dumps(detected),
            pageCount=result["page_count"],
            billablePages=result["billable_pages"],
            ocrEngine=result["ocr_engine"],
            totalProcessingMs=result["total_processing_ms"],
            errorMessage=None,
            errorCode=None,
            completedAt=None,
        )
        log.info("job %s awaiting_selection (%s fields)", job_id, len(detected))
    except Exception as e:  # noqa: BLE001
        log.exception("job %s parse failed", job_id)
        db.update_job(
            job_id,
            status="failed",
            stage="failed",
            errorCode="PROCESSING_FAILED",
            errorMessage=str(e)[:500],
            completedAt=datetime.now(timezone.utc),
        )


def _process_extract(job: dict) -> None:
    job_id = job["id"]
    try:
        selected = json.loads(job.get("selectedFieldsJson") or "[]")
        custom_raw = json.loads(job.get("customFieldAttemptsJson") or "[]")
        custom_queries = [
            (c.get("query") if isinstance(c, dict) else str(c)) for c in custom_raw
        ]
        preview = job.get("previewMarkdown") or ""
        result = asyncio.run(run_extraction(preview, selected, custom_queries))

        db.update_job(
            job_id,
            status="completed",
            stage="done",
            extractedJson=json.dumps(result["extracted"]),
            confidenceJson=json.dumps(result["confidence"]),
            customFieldAttemptsJson=json.dumps(result["custom_attempts"]),
            llmModelUsed=result["llm_model_used"],
            llmTokensIn=result["tokens_in"],
            llmTokensOut=result["tokens_out"],
            usedFallback=result["used_fallback"],
            completedAt=datetime.now(timezone.utc),
            originalDeletedAt=datetime.now(timezone.utc),
            errorMessage=None,
            errorCode=None,
        )
        if job.get("storageKey"):
            _delete_original(job["storageKey"])
        log.info(
            "job %s extracted via %s fallback=%s",
            job_id,
            result["llm_model_used"],
            result["used_fallback"],
        )
    except Exception as e:  # noqa: BLE001
        log.exception("job %s extract failed", job_id)
        db.update_job(
            job_id,
            status="failed",
            stage="extract_failed",
            errorCode="EXTRACT_FAILED",
            errorMessage=str(e)[:500],
            completedAt=datetime.now(timezone.utc),
        )


def _run_parse_job(job_id: str) -> None:
    job = db.claim_job(job_id, "queued")
    if not job:
        return
    _process_parse(job)


def _run_extract_job(job_id: str) -> None:
    job = db.claim_job(job_id, "queued_extract")
    if not job:
        return
    _process_extract(job)


async def _poll_loop(stop: asyncio.Event) -> None:
    log.info("poll loop started (parse + extract)")
    while not stop.is_set():
        try:
            claimed = await asyncio.to_thread(db.claim_next_queued)
            if claimed:
                await asyncio.to_thread(_process_parse, claimed)
                continue
            claimed_ex = await asyncio.to_thread(db.claim_next_extract)
            if claimed_ex:
                await asyncio.to_thread(_process_extract, claimed_ex)
                continue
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


app = FastAPI(title="Nunexa Worker", version="0.3.0", lifespan=lifespan)


@app.get("/health")
def health():
    return {
        "ok": True,
        "service": "nunexa-worker",
        "phase": "P2",
        "gemini": bool(os.environ.get("GEMINI_API_KEY")),
        "upload_dir": os.environ.get("LOCAL_UPLOAD_DIR"),
        "database": bool(os.environ.get("DATABASE_URL")),
    }


@app.post("/jobs/{job_id}/process")
def process_job(job_id: str, background: BackgroundTasks):
    job = db.fetch_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="job not found")
    if job["status"] == "queued":
        background.add_task(_run_parse_job, job_id)
    elif job["status"] == "queued_extract":
        background.add_task(_run_extract_job, job_id)
    else:
        return {"ok": True, "job_id": job_id, "skipped": True, "status": job["status"]}
    return {"ok": True, "job_id": job_id, "accepted": True}


@app.get("/")
def root():
    return {"product": "Nunexa", "phase": "P2"}
