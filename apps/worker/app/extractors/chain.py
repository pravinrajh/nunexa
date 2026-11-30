"""Build ordered fallback chain from env — one provider at a time."""

from __future__ import annotations

import logging
import os

from .gemini_flash_lite import GeminiFlashLiteExtractor
from .heuristic import HeuristicExtractor
from .types import FallbackChain, FieldExtractor

log = logging.getLogger("nunexa.extractors")


def build_chain() -> FallbackChain:
    """
    EXTRACTOR_FALLBACK_CHAIN=gemini-flash-lite,heuristic
    Missing keys skip that adapter (except heuristic always available as last resort for local).
    """
    raw = os.environ.get("EXTRACTOR_FALLBACK_CHAIN", "gemini-flash-lite,heuristic")
    names = [n.strip().lower() for n in raw.split(",") if n.strip()]
    extractors: list[FieldExtractor] = []

    for name in names:
        if name in {"gemini-flash-lite", "gemini", "gemini-flash"}:
            if os.environ.get("GEMINI_API_KEY"):
                extractors.append(GeminiFlashLiteExtractor())
            else:
                log.warning("skip gemini — GEMINI_API_KEY not set")
        elif name in {"heuristic", "rules-heuristic"}:
            extractors.append(HeuristicExtractor())
        else:
            log.warning("unknown extractor in chain: %s", name)

    if not extractors:
        extractors.append(HeuristicExtractor())

    return FallbackChain(extractors=extractors)
