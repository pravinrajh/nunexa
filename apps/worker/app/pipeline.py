"""
P1 pipeline: classify (Stage 0) + Pass-A parse (Stage 1).
No AI calls — matches AI-EXTRACTION-LOCKED.md boundary.
"""

from __future__ import annotations

import math
import os
import time
from pathlib import Path
from typing import Any

import fitz  # PyMuPDF

from .doc_type import classify_doc_type


def upload_root() -> Path:
    raw = os.environ.get("LOCAL_UPLOAD_DIR", "./.tmp/uploads")
    p = Path(raw)
    if p.is_absolute():
        return p
    # worker cwd is apps/worker → monorepo nunexa root is ../..
    return (Path.cwd() / ".." / ".." / raw).resolve()


def resolve_file(storage_key: str) -> Path:
    path = upload_root() / storage_key
    if not path.exists():
        raise FileNotFoundError(f"Upload missing: {path}")
    return path


def _ocr_image_bytes(image_bytes: bytes) -> tuple[str, str]:
    """Returns (text, engine_name)."""
    try:
        import pytesseract
        from PIL import Image
        import io

        img = Image.open(io.BytesIO(image_bytes))
        text = pytesseract.image_to_string(img) or ""
        return text.strip(), "tesseract"
    except Exception as e:  # noqa: BLE001
        return f"[OCR unavailable: {e}]", "none"


def classify_and_parse(path: Path, mime_type: str) -> dict[str, Any]:
    started = time.time()
    suffix = path.suffix.lower()
    is_pdf = mime_type == "application/pdf" or suffix == ".pdf"
    is_image = mime_type.startswith("image/") or suffix in {".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff"}

    if is_image:
        from .image_preprocess import detect_handwriting_hint, preprocess_image_bytes

        data = path.read_bytes()
        data, prep_meta = preprocess_image_bytes(data)
        text, engine = _ocr_image_bytes(data)
        handwriting = detect_handwriting_hint(text)
        tier = "T2" if handwriting else "T1"
        reasons = ["scanned"]
        if handwriting:
            reasons.append("possible_handwriting")
        if prep_meta.get("deskew_degrees"):
            reasons.append("deskewed")
        md = f"# Image OCR\n\n{text}" if text else "# Image OCR\n\n_(empty)_"
        dtype = classify_doc_type(md)
        classification = {
            "source_type": "camera_capture" if "camera" in path.name.lower() else "image_upload",
            "doc_type": dtype["doc_type"],
            "doc_type_confidence": dtype["doc_type_confidence"],
            "page_count": 1,
            "ocr_page_count": 1,
            "classifier_version": "p7-safe-1.0",
            "preprocess": prep_meta,
            "handwriting_suspected": handwriting,
            "pages": [
                {
                    "page_number": 1,
                    "needs_ocr": True,
                    "reasons": reasons,
                    "layout": {"column_count": 1, "is_complex": handwriting, "reasons": reasons},
                    # Handwriting escalates T2 — never claim high confidence silently
                    "pipeline_tier": tier,
                    "max_confidence_cap": 0.65 if handwriting else 0.95,
                }
            ],
        }
        # Camera / photo uploads bill at 1.5× (ceil) per PlanLimit.cameraPageMultiplier
        mult = 1.5 if classification["source_type"] == "camera_capture" else 1.0
        billable = max(1, int(math.ceil(1 * mult)))
        classification["billable_pages"] = billable
        classification["camera_page_multiplier"] = mult
        return {
            "classification": classification,
            "preview_markdown": md,
            "page_count": 1,
            "billable_pages": billable,
            "ocr_engine": engine,
            "total_processing_ms": int((time.time() - started) * 1000),
        }

    if not is_pdf:
        raise ValueError(f"Unsupported type: {mime_type}")

    doc = fitz.open(path)
    pages_out: list[dict[str, Any]] = []
    markdown_parts: list[str] = []
    ocr_pages = 0
    engine_used = "pymupdf"
    any_ocr = False

    for i, page in enumerate(doc):
        page_number = i + 1
        text = (page.get_text("text") or "").strip()
        image_list = page.get_images(full=True)
        text_len = len(text)
        needs_ocr = text_len < 50
        reasons: list[str] = []
        if needs_ocr:
            if image_list or text_len == 0:
                reasons.append("scanned" if text_len == 0 else "sparse-text")
            else:
                reasons.append("no-text")

        layout_reasons: list[str] = []
        # crude table hint: many tab characters or lined structure
        if text.count("\t") > 5 or text.lower().count("total") and text.count("\n") > 8:
            layout_reasons.append("table-likely")

        tier = "T1" if needs_ocr else ("T0" if not layout_reasons else "T0")
        if needs_ocr:
            ocr_pages += 1
            # Render page and OCR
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

        pages_out.append(
            {
                "page_number": page_number,
                "needs_ocr": needs_ocr,
                "reasons": reasons,
                "layout": {
                    "column_count": 1,
                    "is_complex": bool(layout_reasons),
                    "reasons": layout_reasons,
                },
                "pipeline_tier": tier,
            }
        )
        markdown_parts.append(f"## Page {page_number}\n\n{page_text or '_(empty)_'}")

    source_type = "pdf_digital"
    if ocr_pages == len(pages_out) and len(pages_out) > 0:
        source_type = "pdf_scanned"
    elif ocr_pages > 0:
        source_type = "pdf_mixed"

    preview = "\n\n".join(markdown_parts)
    dtype = classify_doc_type(preview)
    classification = {
        "source_type": source_type,
        "doc_type": dtype["doc_type"],
        "doc_type_confidence": dtype["doc_type_confidence"],
        "page_count": len(pages_out),
        "ocr_page_count": ocr_pages,
        "classifier_version": "p7-safe-1.0",
        "pages": pages_out,
    }

    doc.close()
    billable = len(pages_out)
    classification["billable_pages"] = billable
    return {
        "classification": classification,
        "preview_markdown": preview,
        "page_count": len(pages_out),
        "billable_pages": billable,
        "ocr_engine": engine_used if (any_ocr or ocr_pages) else "pymupdf",
        "total_processing_ms": int((time.time() - started) * 1000),
    }


def process_job_record(job: dict[str, Any]) -> dict[str, Any]:
    path = resolve_file(job["storageKey"])
    return classify_and_parse(path, job.get("mimeType") or "")
