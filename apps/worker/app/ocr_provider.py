"""
Modular OCR provider abstraction (Phase 4).

Default: Tesseract via Pillow. Optional PaddleOCR behind OCR_PROVIDER=paddle
only when the package is installed — never forced as a blind replacement.
"""

from __future__ import annotations

import logging
import os
from typing import Protocol

log = logging.getLogger("nunexa.ocr")


class OcrProvider(Protocol):
    name: str

    def recognize(self, image_bytes: bytes) -> tuple[str, float | None]:
        """Return (text, mean_confidence_0_to_1_or_None)."""
        ...


class TesseractOcrProvider:
    name = "tesseract"

    def recognize(self, image_bytes: bytes) -> tuple[str, float | None]:
        try:
            import io

            from PIL import Image
            import pytesseract

            img = Image.open(io.BytesIO(image_bytes))
            # image_to_data gives per-word confidences when available
            try:
                data = pytesseract.image_to_data(img, output_type=pytesseract.Output.DICT)
                texts: list[str] = []
                confs: list[float] = []
                n = len(data.get("text") or [])
                for i in range(n):
                    word = (data["text"][i] or "").strip()
                    if not word:
                        continue
                    texts.append(word)
                    try:
                        c = float(data["conf"][i])
                        if c >= 0:
                            confs.append(c / 100.0)
                    except (TypeError, ValueError, KeyError):
                        pass
                text = " ".join(texts).strip()
                if not text:
                    text = (pytesseract.image_to_string(img) or "").strip()
                mean_conf = sum(confs) / len(confs) if confs else None
                return text, mean_conf
            except Exception:  # noqa: BLE001
                text = (pytesseract.image_to_string(img) or "").strip()
                return text, None
        except Exception as e:  # noqa: BLE001
            return f"[OCR unavailable: {e}]", None


class PaddleOcrProvider:
    """Optional provider — only constructed when paddleocr is importable."""

    name = "paddle"

    def __init__(self) -> None:
        # Lazy import so environments without paddleocr keep working
        from paddleocr import PaddleOCR  # type: ignore

        self._ocr = PaddleOCR(use_angle_cls=True, lang="en", show_log=False)

    def recognize(self, image_bytes: bytes) -> tuple[str, float | None]:
        import io
        import tempfile

        from PIL import Image

        img = Image.open(io.BytesIO(image_bytes)).convert("RGB")
        with tempfile.NamedTemporaryFile(suffix=".png") as tmp:
            img.save(tmp.name)
            result = self._ocr.ocr(tmp.name, cls=True)
        lines: list[str] = []
        confs: list[float] = []
        for block in result or []:
            for row in block or []:
                if not row or len(row) < 2:
                    continue
                txt, conf = row[1][0], row[1][1]
                if txt:
                    lines.append(str(txt))
                try:
                    confs.append(float(conf))
                except (TypeError, ValueError):
                    pass
        mean_conf = sum(confs) / len(confs) if confs else None
        return "\n".join(lines).strip(), mean_conf


_PROVIDER: OcrProvider | None = None


def get_ocr_provider() -> OcrProvider:
    global _PROVIDER
    if _PROVIDER is not None:
        return _PROVIDER

    choice = (os.environ.get("OCR_PROVIDER") or "tesseract").strip().lower()
    if choice in {"paddle", "paddleocr"}:
        try:
            _PROVIDER = PaddleOcrProvider()
            log.info("OCR provider: paddle")
            return _PROVIDER
        except Exception as e:  # noqa: BLE001
            log.warning("PaddleOCR unavailable (%s); falling back to tesseract", e)

    _PROVIDER = TesseractOcrProvider()
    log.info("OCR provider: tesseract")
    return _PROVIDER


def reset_ocr_provider_cache() -> None:
    global _PROVIDER
    _PROVIDER = None


def ocr_image_bytes(image_bytes: bytes) -> tuple[str, str, float | None]:
    """
    Run configured OCR provider.
    Returns (text, engine_name, mean_confidence_or_None).
    """
    provider = get_ocr_provider()
    text, conf = provider.recognize(image_bytes)
    engine = provider.name
    if text.startswith("[OCR unavailable"):
        engine = "none"
    return text, engine, conf
