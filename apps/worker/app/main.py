"""
Nunexa worker — P3 + Phase 3 Financial Integrity:
classify + parse + plan-limit check + field detect + rules (T3) + Stage 3 extract + retryable vs terminal reservation handling.
"""

from __future__ import annotations

import asyncio
import json
import logging
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

from dotenv import load_dotenv
from fastapi import BackgroundTasks, FastAPI, Header, HTTPException

_ROOT = Path(__file__).resolve().parents[3]
load_dotenv(_ROOT / ".env")
load_dotenv(_ROOT / "apps" / "web" / ".env", override=False)

from . import db  # noqa: E402
from .detect_fields import detect_fields  # noqa: E402
from .extract import run_extraction  # noqa: E402
from .logging_utils import configure_worker_logging  # noqa: E402
from .notify import notify_job_event  # noqa: E402
from .pipeline import PlanLimitExceededError, process_job_record  # noqa: E402
from .security import get_internal_secret, verify_internal_secret  # noqa: E402
from .storage import StorageError, delete_storage_object  # noqa: E402
from .validate_extract import validate_extraction as validate_review_fields  # noqa: E402

configure_worker_logging()
log = logging.getLogger("nunexa.worker")


class TransientWorkerError(Exception):
    """Retryable transient error (e.g. upstream network timeout) that should retain the job's quota reservation."""


def _is_retryable_exception(exc: Exception) -> bool:
    if isinstance(exc, TransientWorkerError):
        return True
    if isinstance(exc, (TimeoutError, ConnectionError)):
        return True
    if isinstance(exc, StorageError) and getattr(exc, "code", "") == "STORAGE_UNAVAILABLE":
        return True
    return False


def _can_retry_job(job: dict) -> bool:
    attempt = int(job.get("attemptCount") or 0)
    max_attempts = int(job.get("maxAttempts") or 2)
    return (attempt + 1) < max_attempts


def _delete_original(storage_key: str | None) -> None:
    if not storage_key or storage_key == "pending":
        return
    try:
        delete_storage_object(storage_key)
    except Exception:  # noqa: BLE001
        log.warning("could not delete original object", exc_info=False)


def _load_job_plan_limits(job: dict) -> tuple[int, float]:
    """Load effective (maxPagesPerJob, cameraPageMultiplier) from QuotaReservation -> Plan -> PlanLimit."""
    default_max = 5 if (job.get("guestSessionId") and not job.get("userId")) else 10
    default_mult = 1.5
    try:
        with db.connect() as conn:
            row = conn.execute(
                """
                SELECT pl."maxPagesPerJob", pl."cameraPageMultiplier"
                FROM "QuotaReservation" qr
                JOIN "Plan" p ON p."code" = qr."planCode"
                JOIN "PlanLimit" pl ON pl."planId" = p."id"
                WHERE qr."jobId" = %s
                LIMIT 1
                """,
                (job["id"],),
            ).fetchone()
            if row:
                return (
                    int(row.get("maxPagesPerJob") or default_max),
                    float(row.get("cameraPageMultiplier") or default_mult),
                )
    except Exception:  # noqa: BLE001
        pass
    return default_max, default_mult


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


def _process_parse(job: dict, request_id: str | None = None) -> None:
    job_id = job["id"]
    storage_key = str(job.get("storageKey") or "").strip()
    if not storage_key or storage_key == "pending":
        db.update_job(job_id, status="queued", stage="queued")
        log.warning(
            "job %s claimed before upload finished; waiting for storage key",
            job_id,
            extra={"job_id": job_id, "request_id": request_id, "error_category": "upload_pending"},
        )
        return
    try:
        db.update_job(job_id, stage="parsing")
        max_pages, cam_mult = _load_job_plan_limits(job)
        result = process_job_record(
            job,
            max_pages_per_job=max_pages,
            camera_page_multiplier=cam_mult,
        )
        detected = detect_fields(result["preview_markdown"])
        detected = _merge_template_fields(detected, job.get("templateId"))
        preview = (result.get("preview_markdown") or "").strip()
        preview_empty = (not preview) or preview.endswith("_(empty)_") or preview == "# Image OCR\n\n_(empty)_"

        # Auto-select detected fields so upload → extract works without a manual confirm click
        if not _has_selected_fields(job) and detected and not preview_empty:
            db.update_job(job_id, selectedFieldsJson=json.dumps(detected))
            job = {**job, "selectedFieldsJson": json.dumps(detected)}

        auto_extract = _has_selected_fields(job) and not preview_empty
        if preview_empty:
            db.update_job(
                job_id,
                status="failed",
                stage="ocr_failed",
                classificationJson=json.dumps(result["classification"]),
                previewMarkdown=result["preview_markdown"],
                detectedFieldsJson=json.dumps(detected),
                pageCount=result["page_count"],
                billablePages=result["billable_pages"],
                ocrEngine=result["ocr_engine"],
                totalProcessingMs=result["total_processing_ms"],
                errorCode="OCR_EMPTY",
                errorMessage=(
                    "Could not read text from this file (OCR returned empty). "
                    "Try a clearer photo, a digital PDF, or set GEMINI_API_KEY for vision fallback later."
                ),
                completedAt=datetime.now(timezone.utc),
            )
            log.warning(
                "job %s OCR empty — marked failed",
                job_id,
                extra={"job_id": job_id, "request_id": request_id, "error_category": "ocr"},
            )
            notify_job_event(job_id, "extraction.failed", request_id=request_id)
        elif auto_extract:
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
            # Verify parsed page count & adjust quota reservation before spending Stage 3 LLM tokens
            parsed_ack = notify_job_event(job_id, "extraction.parsed", request_id=request_id)
            if parsed_ack and parsed_ack.get("aborted"):
                log.warning(
                    "job %s aborted after parse quota check (%s)",
                    job_id,
                    parsed_ack.get("error_code"),
                    extra={"job_id": job_id, "request_id": request_id},
                )
                return

            log.info(
                "job %s auto queued_extract (%s fields)",
                job_id,
                len(detected),
                extra={"job_id": job_id, "request_id": request_id},
            )
            claimed = db.claim_job(job_id, "queued_extract")
            if claimed:
                _process_extract(claimed, request_id=request_id)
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
            log.info(
                "job %s awaiting_selection (%s fields)",
                job_id,
                len(detected),
                extra={"job_id": job_id, "request_id": request_id},
            )
            notify_job_event(job_id, "extraction.review_required", request_id=request_id)
    except PlanLimitExceededError as e:
        log.warning(
            "job %s exceeded plan limit: %s",
            job_id,
            e.code,
            extra={"job_id": job_id, "request_id": request_id, "error_category": "plan_limit"},
        )
        _delete_original(job.get("storageKey"))
        db.update_job(
            job_id,
            status="failed",
            stage="failed",
            errorCode=e.code,
            errorMessage=e.message,
            completedAt=datetime.now(timezone.utc),
            originalDeletedAt=datetime.now(timezone.utc),
        )
        notify_job_event(job_id, "extraction.failed", request_id=request_id)
    except Exception as e:  # noqa: BLE001
        if _is_retryable_exception(e) and _can_retry_job(job):
            next_attempt = int(job.get("attemptCount") or 0) + 1
            log.warning(
                "job %s transient parse failure (attempt %s); retaining quota reservation for retry",
                job_id,
                next_attempt,
                extra={"job_id": job_id, "request_id": request_id, "error_category": "transient_parse"},
            )
            db.update_job(
                job_id,
                status="queued",
                stage="retrying",
                attemptCount=next_attempt,
                errorCode=None,
                errorMessage=None,
            )
            return

        err_code = e.code if isinstance(e, StorageError) else "PROCESSING_FAILED"
        err_msg = (
            "Stored document could not be retrieved for processing"
            if isinstance(e, StorageError)
            else "Document parsing failed"
        )
        log.exception(
            "job %s terminal parse failure",
            job_id,
            extra={"job_id": job_id, "request_id": request_id, "error_category": "parse"},
        )
        _delete_original(job.get("storageKey"))
        db.update_job(
            job_id,
            status="failed",
            stage="failed",
            attemptCount=int(job.get("attemptCount") or 0) + 1,
            errorCode=err_code,
            errorMessage=err_msg,
            completedAt=datetime.now(timezone.utc),
            originalDeletedAt=datetime.now(timezone.utc),
        )
        notify_job_event(job_id, "extraction.failed", request_id=request_id)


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


def _process_extract(job: dict, request_id: str | None = None) -> None:
    job_id = job["id"]
    try:
        selected = json.loads(job.get("selectedFieldsJson") or "[]")
        custom_raw = json.loads(job.get("customFieldAttemptsJson") or "[]")
        custom_queries = [
            (c.get("query") if isinstance(c, dict) else str(c)) for c in custom_raw
        ]
        preview = job.get("previewMarkdown") or ""
        template_id = job.get("templateId")
        template_rules, template_doc_type = _load_template_rules(template_id)

        classification: dict = {}
        try:
            classification = json.loads(job.get("classificationJson") or "{}")
        except (json.JSONDecodeError, TypeError):
            classification = {}

        # Prefer Stage 0 classifier; template documentType is a soft hint only
        doc_type = classification.get("doc_type") or template_doc_type
        doc_family = classification.get("doc_family")
        ocr_cap = None
        pages = classification.get("pages") or []
        caps = [p.get("max_confidence_cap") for p in pages if p.get("max_confidence_cap") is not None]
        if classification.get("handwriting_suspected") or caps:
            ocr_cap = min(caps) if caps else 0.65

        result = asyncio.run(
            run_extraction(
                preview,
                selected,
                custom_queries,
                organization_id=job.get("organizationId"),
                template_id=template_id,
                template_rules=template_rules,
                doc_type=doc_type,
                doc_family=doc_family,
                line_items_hint=classification.get("line_items"),
                ocr_confidence_cap=ocr_cap,
            )
        )

        confidence = dict(result["confidence"] or {})
        # Attach review-ready metadata without changing per-field score contract
        if result.get("validation") is not None:
            confidence["_validation"] = result["validation"]
        if result.get("field_evidence") is not None:
            confidence["_field_evidence"] = result["field_evidence"]
        if result.get("line_items"):
            confidence["_line_items"] = result["line_items"]
        confidence["_extraction_method"] = result.get("extraction_method")

        if ocr_cap is not None:
            confidence = {
                k: (min(float(v), ocr_cap) if isinstance(v, (int, float)) else v)
                for k, v in confidence.items()
            }

        # Deep India-doc validation (GSTIN checksum, PAN, tax math) from run_extraction.
        deep_validation = result.get("validation")
        # Remote soft validation: required fields -> review_required, plus format warnings.
        review_validation = validate_review_fields(
            result["extracted"], selected if isinstance(selected, list) else []
        )
        validation_payload: dict | None = dict(deep_validation) if isinstance(deep_validation, dict) else None
        merged_validation = dict(review_validation)
        if validation_payload is not None:
            warnings = list(review_validation.get("warnings") or [])
            for issue in validation_payload.get("issues") or []:
                msg = issue.get("message") if isinstance(issue, dict) else str(issue)
                if msg and msg not in warnings:
                    warnings.append(msg)
            for fr in validation_payload.get("fields") or []:
                msg = fr.get("message") if isinstance(fr, dict) else None
                if msg and msg not in warnings:
                    warnings.append(msg)
            merged_validation = {
                **validation_payload,
                **review_validation,
                "warnings": warnings,
                "ok": bool(review_validation.get("ok")) and bool(validation_payload.get("valid", True)) and not warnings,
            }
        # Safe: keep original file so user can re-extract with different fields.
        # Ops retention cron deletes the binary later.
        needs_review = bool(merged_validation.get("review_required"))
        status = "review_required" if needs_review else "completed"
        stage = "review_required" if needs_review else "done"
        event = "extraction.review_required" if needs_review else "extraction.completed"

        db.update_job(
            job_id,
            status=status,
            stage=stage,
            extractedJson=json.dumps(result["extracted"]),
            confidenceJson=json.dumps(confidence),
            validationJson=json.dumps(merged_validation),
            customFieldAttemptsJson=json.dumps(result["custom_attempts"]),
            llmModelUsed=result["llm_model_used"],
            llmTokensIn=result["tokens_in"],
            llmTokensOut=result["tokens_out"],
            usedFallback=result["used_fallback"],
            completedAt=datetime.now(timezone.utc),
            # Keep original for side-by-side review; retention / forget still purge later.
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
            extra={"job_id": job_id, "request_id": request_id},
        )
        notify_job_event(job_id, event, request_id=request_id)
    except Exception as e:  # noqa: BLE001
        if _is_retryable_exception(e) and _can_retry_job(job):
            next_attempt = int(job.get("attemptCount") or 0) + 1
            log.warning(
                "job %s transient extract failure (attempt %s); retaining quota reservation for retry",
                job_id,
                next_attempt,
                extra={"job_id": job_id, "request_id": request_id, "error_category": "transient_extract"},
            )
            db.update_job(
                job_id,
                status="queued_extract",
                stage="retrying",
                attemptCount=next_attempt,
                errorCode=None,
                errorMessage=None,
            )
            return

        log.exception(
            "job %s terminal extract failure",
            job_id,
            extra={"job_id": job_id, "request_id": request_id, "error_category": "extract"},
        )
        _delete_original(job.get("storageKey"))
        db.update_job(
            job_id,
            status="failed",
            stage="extract_failed",
            attemptCount=int(job.get("attemptCount") or 0) + 1,
            errorCode="EXTRACT_FAILED",
            errorMessage="Document extraction failed",
            completedAt=datetime.now(timezone.utc),
            originalDeletedAt=datetime.now(timezone.utc),
        )
        notify_job_event(job_id, "extraction.failed", request_id=request_id)


def _run_parse_job(job_id: str, request_id: str | None = None) -> None:
    job = db.claim_job(job_id, "queued")
    if not job:
        return
    _process_parse(job, request_id=request_id)


def _run_extract_job(job_id: str, request_id: str | None = None) -> None:
    job = db.claim_job(job_id, "queued_extract")
    if not job:
        return
    _process_extract(job, request_id=request_id)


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


app = FastAPI(title="Nunexa Worker", version="0.7.0", lifespan=lifespan)


@app.get("/health")
def health():
    return {
        "ok": True,
        "service": "nunexa-worker",
    }


@app.post("/jobs/{job_id}/process")
def process_job(
    job_id: str,
    background: BackgroundTasks,
    x_internal_secret: str | None = Header(default=None, alias="X-Internal-Secret"),
    x_request_id: str | None = Header(default=None, alias="X-Request-Id"),
):
    expected = get_internal_secret()
    if not expected:
        raise HTTPException(status_code=503, detail="internal auth not configured")
    if not verify_internal_secret(expected, x_internal_secret):
        raise HTTPException(status_code=401, detail="unauthorized")

    job = db.fetch_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="job not found")
    if job["status"] == "queued":
        background.add_task(_run_parse_job, job_id, x_request_id)
    elif job["status"] == "queued_extract":
        background.add_task(_run_extract_job, job_id, x_request_id)
    else:
        return {"ok": True, "job_id": job_id, "skipped": True, "status": job["status"]}
    return {"ok": True, "job_id": job_id, "accepted": True}


@app.get("/")
def root():
    return {"service": "nunexa-worker", "ok": True}
