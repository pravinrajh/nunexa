"""Document fingerprint for Document Memory matching (no AI)."""

from __future__ import annotations

import hashlib
import re


def compute_fingerprint(preview_markdown: str) -> str:
    """
    Stable-ish layout fingerprint from label-like lines (not full text values).
    Same vendor invoice format → same fingerprint even when amounts differ.
    """
    text = preview_markdown or ""
    labels: list[str] = []
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        # Keep left side of "Label: value" or short ALLCAPS / title lines
        if ":" in line:
            left = line.split(":", 1)[0].strip().lower()
            left = re.sub(r"\s+", " ", left)
            if 2 <= len(left) <= 40:
                labels.append(left)
        elif re.match(r"^[A-Za-z][A-Za-z0-9 \-/]{2,40}$", line):
            labels.append(re.sub(r"\s+", " ", line.lower()))
    # Dedupe preserve order, take first 24 labels
    seen: set[str] = set()
    ordered: list[str] = []
    for lab in labels:
        if lab not in seen:
            seen.add(lab)
            ordered.append(lab)
        if len(ordered) >= 24:
            break
    blob = "|".join(ordered) if ordered else text[:200].lower()
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()[:32]
