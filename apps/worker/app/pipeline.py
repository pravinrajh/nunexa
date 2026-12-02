"""
P1 pipeline: classify (Stage 0) + Pass-A parse (Stage 1) + authoritative plan-limit & billable page enforcement.
No AI calls — matches AI-EXTRACTION-LOCKED.md boundary.

Phase 4: multi-signal doc classification, modular OCR, layout/line-item heuristics.
"""

from __future__ import annotations

import math
import time
from pathlib import Path
from typing import Any

import fitz  # PyMuPDF

from .classify import CLASSIFIER_VERSION, classify_document_text
from .doc_type import classify_doc_type
from .document_model import BBox, PageModel, ParsedDocument, TextBlock
from .line_items import extract_line_items_by_page
from .storage import (
    LocalStorageProvider,
    open_storage_temp_file,
    upload_root as _storage_upload_root,
)


class PlanLimitExceededError(Exception):
    """Terminal plan-limit violation detected during authoritative server/worker parsing."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def upload_root() -> Path:
    return _storage_upload_root()


def resolve_file(storage_key: str) -> Path:
    path = LocalStorageProvider().resolve_path(storage_key)
    if not path.exists():
        raise FileNotFoundError(f"Upload missing: {path}")
    return path


def _compute_billable_pages(
    page_count: int,
    capture_source: str,
    camera_page_multiplier: float = 1.5,
) -> int:
    safe_pages = max(1, int(page_count))
    if capture_source != "camera":
        return safe_pages
    mult_bps = max(10000, int(round(camera_page_multiplier * 10000)))
    return max(1, int(math.ceil((safe_pages * mult_bps) / 10000)))


def _ocr_image_bytes(image_bytes: bytes) -> tuple[str, str]:
    """
    Returns (text, engine_name). Kept as a patch point for tests.
    Confidence is available via ocr_provider.ocr_image_bytes when needed.
    """
    from .ocr_provider import ocr_image_bytes

    text, engine, _conf = ocr_image_bytes(image_bytes)
    return text, engine


def _inspect_image_frame_count(image_bytes: bytes) -> int:
    try:
        import io
        from PIL import Image

        with Image.open(io.BytesIO(image_bytes)) as img:
            return max(1, int(getattr(img, "n_frames", 1) or 1))
    except Exception:  # noqa: BLE001
        return 1


def _blocks_from_pymupdf_page(page: Any, page_number: int, page_text: str) -> list[TextBlock]:
    """Preserve reading-order text blocks + bboxes when PyMuPDF dict is available."""
    blocks: list[TextBlock] = []
    try:
        d = page.get_text("dict")
        order = 0
        for bi, block in enumerate(d.get("blocks") or []):
            if block.get("type") != 0:
                continue
            lines: list[str] = []
            for line in block.get("lines") or []:
                spans = line.get("spans") or []
                line_txt = "".join(s.get("text") or "" for s in spans).strip()
                if line_txt:
                    lines.append(line_txt)
            text = "\n".join(lines).strip()
            if not text:
                continue
            bbox_raw = block.get("bbox") or [0, 0, 0, 0]
            blocks.append(
                TextBlock(
                    text=text,
                    page_number=page_number,
                    block_index=bi,
                    bbox=BBox(
                        x0=float(bbox_raw[0]),
                        y0=float(bbox_raw[1]),
                        x1=float(bbox_raw[2]),
                        y1=float(bbox_raw[3]),
                    ),
                    reading_order=order,
                )
            )
            order += 1
    except Exception:  # noqa: BLE001
        if page_text.strip():
            blocks.append(
                TextBlock(text=page_text, page_number=page_number, block_index=0, reading_order=0)
            )
    if not blocks and page_text.strip():
        blocks.append(
            TextBlock(text=page_text, page_number=page_number, block_index=0, reading_order=0)
        )
    return blocks


def _apply_classification(doc: ParsedDocument) -> None:
    result = classify_document_text(doc.flat_text(), page_count=doc.page_count or 1)
    doc.doc_type = result.doc_type
    doc.doc_family = result.doc_family
    doc.doc_type_confidence = result.confidence
    if result.doc_type == "unknown":
        # Safe heuristic fallback (keeps KYC / PO / receipt hints when Stage 0 is uncertain).
        fallback = classify_doc_type(doc.flat_text())
        if fallback["doc_type"] != "unknown":
            doc.doc_type = fallback["doc_type"]
            doc.doc_type_confidence = fallback["doc_type_confidence"]
    doc.uncertain = result.uncertain
    doc.classifier_evidence = [
        {"signal": e.signal, "weight": e.weight, "detail": e.detail} for e in result.evidence
    ]
    doc.classifier_version = result.classifier_version or CLASSIFIER_VERSION


def classify_and_parse(
    path: Path,
    mime_type: str,
    *,
    capture_source: str = "upload",
    max_pages_per_job: int | None = None,
    camera_page_multiplier: float = 1.5,
) -> dict[str, Any]:
    started = time.time()
    suffix = path.suffix.lower()
    is_pdf = mime_type == "application/pdf" or suffix == ".pdf"
    is_image = mime_type.startswith("image/") or suffix in {".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff"}
    normalized_capture = (capture_source or "upload").strip().lower()

    if is_image:
        from .image_preprocess import detect_handwriting_hint, preprocess_image_bytes

        raw_bytes = path.read_bytes()
        frame_count = _inspect_image_frame_count(raw_bytes)
        if max_pages_per_job is not None and frame_count > max_pages_per_job:
            raise PlanLimitExceededError(
                "MAX_PAGES_PER_JOB_EXCEEDED",
                f"Image has {frame_count} frames/pages, exceeding plan limit of {max_pages_per_job} pages.",
            )

        data, prep_meta = preprocess_image_bytes(raw_bytes)
        # Patch point for tests: _ocr_image_bytes (returns text, engine)
        text, engine = _ocr_image_bytes(data)
        ocr_conf: float | None = None

        handwriting = detect_handwriting_hint(text)
        tier = "T2" if handwriting else "T1"
        reasons = ["scanned"]
        if handwriting:
            reasons.append("possible_handwriting")
        if prep_meta.get("deskew_degrees"):
            reasons.append("deskewed")

        source_type = "camera_capture" if normalized_capture == "camera" else "image_upload"
        effective_mult = camera_page_multiplier if source_type == "camera_capture" else 1.0
        billable = _compute_billable_pages(
            frame_count,
            "camera" if source_type == "camera_capture" else "upload",
            camera_page_multiplier,
        )

        page = PageModel(
            page_number=1,
            text=text,
            needs_ocr=True,
            blocks=[
                TextBlock(
                    text=text,
                    page_number=1,
                    block_index=0,
                    reading_order=0,
                    ocr_confidence=ocr_conf,
                )
            ]
            if text
            else [],
            pipeline_tier=tier,
            reasons=reasons,
        )
        if handwriting:
            page.reasons = reasons

        doc = ParsedDocument(
            source_type=source_type,
            capture_source=normalized_capture,
            page_count=frame_count,
            billable_pages=billable,
            ocr_engine=engine,
            pages=[page],
            metadata={
                "preprocess": prep_meta,
                "handwriting_suspected": handwriting,
                "camera_page_multiplier": effective_mult,
                "pages_extra": [
                    {
                        "page_number": 1,
                        "max_confidence_cap": 0.65 if handwriting else 0.95,
                    }
                ],
            },
        )
        _apply_classification(doc)
        doc.line_items = extract_line_items_by_page([(1, text)])

        out = {
            "classification": doc.to_classification_dict(),
            "preview_markdown": f"# Image OCR\n\n{text}" if text else "# Image OCR\n\n_(empty)_",
            "page_count": frame_count,
            "billable_pages": billable,
            "ocr_engine": engine,
            "line_items": doc.line_items,
            "total_processing_ms": int((time.time() - started) * 1000),
        }
        # Preserve max_confidence_cap on page entry for Stage 3 capping
        pages = out["classification"].get("pages") or []
        if pages:
            pages[0]["max_confidence_cap"] = 0.65 if handwriting else 0.95
            pages[0]["layout"] = {
                "column_count": 1,
                "is_complex": handwriting,
                "reasons": reasons,
            }
        return out

    if not is_pdf:
        raise ValueError(f"Unsupported type: {mime_type}")

    doc_pdf = fitz.open(path)
    try:
        total_pages = len(doc_pdf)
        if total_pages <= 0:
            raise ValueError("PDF contains 0 pages")
        if max_pages_per_job is not None and total_pages > max_pages_per_job:
            raise PlanLimitExceededError(
                "MAX_PAGES_PER_JOB_EXCEEDED",
                f"Document has {total_pages} pages, exceeding plan limit of {max_pages_per_job} pages per job.",
            )

        page_models: list[PageModel] = []
        ocr_pages = 0
        engine_used = "pymupdf"
        any_ocr = False
        page_texts: list[tuple[int, str]] = []

        for i, page in enumerate(doc_pdf):
            page_number = i + 1
            text = (page.get_text("text") or "").strip()
            image_list = page.get_images(full=True)
            text_len = len(text)
            needs_ocr = text_len < 50
            reasons: list[str] = []
            ocr_conf: float | None = None
            if needs_ocr:
                if image_list or text_len == 0:
                    reasons.append("scanned" if text_len == 0 else "sparse-text")
                else:
                    reasons.append("no-text")

            layout_reasons: list[str] = []
            if text.count("\t") > 5 or (text.lower().count("total") and text.count("\n") > 8):
                layout_reasons.append("table-likely")
                reasons = list(dict.fromkeys([*reasons, *layout_reasons]))

            tier = "T1" if needs_ocr else "T0"
            if needs_ocr:
                ocr_pages += 1
                pix = page.get_pixmap(matrix=fitz.Matrix(2, 2))
                img_bytes = pix.tobytes("png")
                ocr_text, engine = _ocr_image_bytes(img_bytes)
                any_ocr = True
                engine_used = engine if engine != "none" else engine_used
                page_text = ocr_text if ocr_text and not ocr_text.startswith("[OCR unavailable") else text
                if ocr_text.startswith("[OCR unavailable") and not text:
                    page_text = ocr_text
            else:
                page_text = text

            blocks = _blocks_from_pymupdf_page(page, page_number, page_text)
            if needs_ocr and ocr_conf is not None:
                for b in blocks:
                    b.ocr_confidence = ocr_conf

            page_models.append(
                PageModel(
                    page_number=page_number,
                    text=page_text,
                    needs_ocr=needs_ocr,
                    blocks=blocks,
                    pipeline_tier=tier,
                    reasons=reasons,
                )
            )
            page_texts.append((page_number, page_text))
    finally:
        doc_pdf.close()

    source_type = "pdf_digital"
    if ocr_pages == len(page_models) and len(page_models) > 0:
        source_type = "pdf_scanned"
    elif ocr_pages > 0:
        source_type = "pdf_mixed"

    billable = len(page_models)
    parsed = ParsedDocument(
        source_type=source_type,
        capture_source=normalized_capture if normalized_capture != "camera" else "upload",
        page_count=len(page_models),
        billable_pages=billable,
        ocr_engine=engine_used if (any_ocr or ocr_pages) else "pymupdf",
        pages=page_models,
    )
    _apply_classification(parsed)
    parsed.line_items = extract_line_items_by_page(page_texts)

    return {
        "classification": parsed.to_classification_dict(),
        "preview_markdown": parsed.preview_markdown(),
        "page_count": len(page_models),
        "billable_pages": billable,
        "ocr_engine": parsed.ocr_engine,
        "line_items": parsed.line_items,
        "total_processing_ms": int((time.time() - started) * 1000),
    }


def process_job_record(
    job: dict[str, Any],
    *,
    max_pages_per_job: int | None = None,
    camera_page_multiplier: float = 1.5,
) -> dict[str, Any]:
    capture_source = str(job.get("captureSource") or "upload")
    with open_storage_temp_file(job["storageKey"], file_name=job.get("fileName")) as tmp_path:
        return classify_and_parse(
            tmp_path,
            job.get("mimeType") or "",
            capture_source=capture_source,
            max_pages_per_job=max_pages_per_job,
            camera_page_multiplier=camera_page_multiplier,
        )
