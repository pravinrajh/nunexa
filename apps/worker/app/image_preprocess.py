"""Camera image hardening: contrast + optional deskew (no AI)."""

from __future__ import annotations

import io
import logging
from typing import Any

from PIL import Image, ImageEnhance, ImageOps

log = logging.getLogger("nunexa.preprocess")


def preprocess_image_bytes(data: bytes) -> tuple[bytes, dict[str, Any]]:
    """
    Autocontrast + mild sharpen. Deskew when PIL can estimate via EXIF orientation
    and a cheap projection heuristic.
    """
    meta: dict[str, Any] = {"preprocess": []}
    try:
        img = Image.open(io.BytesIO(data))
        img = ImageOps.exif_transpose(img)
        meta["preprocess"].append("exif_transpose")
        if img.mode not in ("RGB", "L"):
            img = img.convert("RGB")
            meta["preprocess"].append("rgb")

        # Autocontrast helps phone photos of invoices
        img = ImageOps.autocontrast(img, cutoff=1)
        meta["preprocess"].append("autocontrast")

        enhancer = ImageEnhance.Contrast(img)
        img = enhancer.enhance(1.15)
        meta["preprocess"].append("contrast_1.15")

        angle = _estimate_skew_degrees(img)
        if abs(angle) >= 0.8 and abs(angle) <= 15:
            img = img.rotate(angle, expand=True, fillcolor="white" if img.mode == "RGB" else 255)
            meta["preprocess"].append(f"deskew_{angle:.1f}")
            meta["deskew_degrees"] = angle
        else:
            meta["deskew_degrees"] = 0.0

        out = io.BytesIO()
        fmt = "PNG"
        img.save(out, format=fmt)
        return out.getvalue(), meta
    except Exception as e:  # noqa: BLE001
        log.warning("preprocess skipped: %s", e)
        meta["preprocess"].append("skipped")
        meta["error"] = str(e)[:120]
        return data, meta


def _estimate_skew_degrees(img: Image.Image) -> float:
    """Cheap horizontal projection variance sweep — good enough for small deskew."""
    gray = img.convert("L").resize((min(400, img.width), max(1, int(img.height * min(400, img.width) / img.width))))
    best_angle = 0.0
    best_score = -1.0
    for tenths in range(-40, 41, 5):  # -4.0 … 4.0 deg in 0.5 steps, then widen
        angle = tenths / 10.0
        rotated = gray.rotate(angle, resample=Image.BICUBIC, fillcolor=255)
        # score: variance of row means (text lines → high variance when aligned)
        w, h = rotated.size
        pixels = list(rotated.getdata())
        row_means = []
        for y in range(h):
            row = pixels[y * w : (y + 1) * w]
            row_means.append(sum(row) / w)
        mean = sum(row_means) / len(row_means)
        var = sum((v - mean) ** 2 for v in row_means) / len(row_means)
        if var > best_score:
            best_score = var
            best_angle = angle
    # second pass wider if still flat
    if best_angle == 0.0:
        for tenths in list(range(-120, -40, 10)) + list(range(50, 121, 10)):
            angle = tenths / 10.0
            rotated = gray.rotate(angle, resample=Image.BICUBIC, fillcolor=255)
            w, h = rotated.size
            pixels = list(rotated.getdata())
            row_means = [sum(pixels[y * w : (y + 1) * w]) / w for y in range(h)]
            mean = sum(row_means) / len(row_means)
            var = sum((v - mean) ** 2 for v in row_means) / len(row_means)
            if var > best_score:
                best_score = var
                best_angle = angle
    return best_angle


def detect_handwriting_hint(ocr_text: str) -> bool:
    """Heuristic: sparse alnum + many short tokens → possible handwriting → escalate T2."""
    if not ocr_text or len(ocr_text.strip()) < 20:
        return True
    tokens = [t for t in ocr_text.split() if t.strip()]
    if not tokens:
        return True
    short = sum(1 for t in tokens if len(t) <= 2)
    return (short / len(tokens)) > 0.55
