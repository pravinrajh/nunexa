"""
Nunexa worker — P3: classify + parse + field detect + rules (T3) + Stage 3 extract.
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
from .notify import notify_job_event  # noqa: E402
from .pipeline import process_job_record, resolve_file, upload_root  # noqa: E402
from .validate_extract import validate_extraction  # noqa: E402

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


def _merge_template_fields(detected: list, template_id: str | None) -> list:
    if not template_id:
        return detected
    with db.connect() as conn:
        row = conn.execute(
            'SELECT "fieldsJson" FROM "Template" WHERE id = %s',
            (template_id,),
        ).fetchone()
    if not row or not row.get("fieldsJson"):
        return detected
    try:
        tfields = json.loads(row["fieldsJson"])
    except json.JSONDecodeError:
        return detected
    if not isinstance(tfields, list):
        return detected
    by_name = {d.get("name"): d for d in detected if d.get("name")}
    merged = list(detected)
    for f in tfields:
        name = f.get("name")
        if not name:
            continue
        if name in by_name:
            by_name[name]["required"] = bool(f.get("required"))
            if f.get("description"):
                by_name[name]["description"] = f["description"]
            if f.get("type"):
                by_name[name]["type"] = f["type"]
        else:
            merged.append(
                {
                    "name": name,
                    "type": f.get("type") or "string",
                    "required": bool(f.get("required")),
                    "description": f.get("description") or name,
                    "sample": None,
                    "confidence": 0.5,
                }
            )
    return merged


def _has_selected_fields(job: dict) -> bool:
    raw = job.get("selectedFieldsJson") or "[]"
    try:
        parsed = json.loads(raw)
        return isinstance(parsed, list) and len(parsed) > 0
    except json.JSONDecodeError:
        return False


def _process_parse(job: dict) -> None:
    job_id = job["id"]
    try:
        db.update_job(job_id, stage="parsing")
        result = process_job_record(job)
        detected = detect_fields(result["preview_markdown"])
        detected = _merge_template_fields(detected, job.get("templateId"))
        auto_extract = _has_selected_fields(job)
        if auto_extract:
            db.update_job(
                job_id,
                status="queued_extract",
                stage="queued_extract",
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
            log.info("job %s auto queued_extract (%s fields)", job_id, len(detected))
            claimed = db.claim_job(job_id, "queued_extract")
            if claimed:
                _process_extract(claimed)
        else:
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
            notify_job_event(job_id, "extraction.review_required")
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
        notify_job_event(job_id, "extraction.failed")


def _load_template_rules(template_id: str | None) -> tuple[list, str | None]:
    if not template_id:
        return [], None
    with db.connect() as conn:
        row = conn.execute(
            'SELECT "extractionRulesJson", "documentType" FROM "Template" WHERE id = %s',
            (template_id,),
        ).fetchone()
    if not row:
        return [], None
    rules = []
    if row.get("extractionRulesJson"):
        try:
            parsed = json.loads(row["extractionRulesJson"])
            rules = parsed if isinstance(parsed, list) else parsed.get("extraction_rules", [])
        except json.JSONDecodeError:
            rules = []
    return rules, row.get("documentType")


def _process_extract(job: dict) -> None:
    job_id = job["id"]
    try:
        selected = json.loads(job.get("selectedFieldsJson") or "[]")
        custom_raw = json.loads(job.get("customFieldAttemptsJson") or "[]")
        custom_queries = [
            (c.get("query") if isinstance(c, dict) else str(c)) for c in custom_raw
        ]
        preview = job.get("previewMarkdown") or ""
        template_id = job.get("templateId")
        template_rules, doc_type = _load_template_rules(template_id)
        result = asyncio.run(
            run_extraction(
                preview,
                selected,
                custom_queries,
                organization_id=job.get("organizationId"),
                template_id=template_id,
                template_rules=template_rules,
                doc_type=doc_type,
            )
        )

        confidence = dict(result["confidence"] or {})
        # Cap confidence when classification flagged handwriting (never silent high confidence)
        try:
            classification = json.loads(job.get("classificationJson") or "{}")
            pages = classification.get("pages") or []
            caps = [p.get("max_confidence_cap") for p in pages if p.get("max_confidence_cap") is not None]
            if classification.get("handwriting_suspected") or caps:
                cap = min(caps) if caps else 0.65
                confidence = {k: min(float(v), cap) for k, v in confidence.items()}
        except (json.JSONDecodeError, TypeError, ValueError):
            pass

        selected = json.loads(job.get("selectedFieldsJson") or "[]")
        validation = validate_extraction(result["extracted"], selected if isinstance(selected, list) else [])
        # Safe: keep original file so user can re-extract with different fields.
        # Ops retention cron deletes the binary later.
        needs_review = bool(validation.get("review_required"))
        status = "review_required" if needs_review else "completed"
        stage = "review_required" if needs_review else "done"
        event = "extraction.review_required" if needs_review else "extraction.completed"

        db.update_job(
            job_id,
            status=status,
            stage=stage,
            extractedJson=json.dumps(result["extracted"]),
            confidenceJson=json.dumps(confidence),
            validationJson=json.dumps(validation),
            customFieldAttemptsJson=json.dumps(result["custom_attempts"]),
            llmModelUsed=result["llm_model_used"],
            llmTokensIn=result["tokens_in"],
            llmTokensOut=result["tokens_out"],
            usedFallback=result["used_fallback"],
            completedAt=datetime.now(timezone.utc),
            errorMessage=None,
            errorCode=None,
        )
        log.info(
            "job %s extracted via %s rules=%s fallback=%s review=%s",
            job_id,
            result["llm_model_used"],
            result.get("used_rules"),
            result["used_fallback"],
            needs_review,
        )
        notify_job_event(job_id, event)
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
        notify_job_event(job_id, "extraction.failed")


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


app = FastAPI(title="Nunexa Worker", version="0.6.0", lifespan=lifespan)


@app.get("/health")
def health():
    return {
        "ok": True,
        "service": "nunexa-worker",
        "phase": "P6",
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
    return {"product": "Nunexa", "phase": "P6"}
