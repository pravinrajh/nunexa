"""
Stage 3 field extractors — FROZEN contract (see product-spec/brd/AI-EXTRACTION-LOCKED.md).

Only the worker reads provider secrets and calls AI APIs.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Protocol


@dataclass
class FieldDef:
    name: str
    type: str | None = None
    required: bool = False
    description: str | None = None


@dataclass
class ExtractResult:
    data: dict[str, Any]
    provider: str
    model: str
    tokens_in: int | None = None
    tokens_out: int | None = None


class FieldExtractor(Protocol):
    provider: str

    async def extract(
        self,
        text: str,
        fields: list[FieldDef],
        instruction: str | None = None,
    ) -> ExtractResult: ...


@dataclass
class FallbackChain:
    """Ordered list — one provider at a time. Never call all together."""

    extractors: list[FieldExtractor] = field(default_factory=list)

    async def extract(
        self,
        text: str,
        fields: list[FieldDef],
        instruction: str | None = None,
    ) -> tuple[ExtractResult, bool]:
        """Returns (result, used_fallback). Raises if every provider fails."""
        last_error: Exception | None = None
        for i, extractor in enumerate(self.extractors):
            try:
                result = await extractor.extract(text, fields, instruction)
                if not result.data:
                    raise ValueError(f"{extractor.provider}: empty JSON")
                return result, i > 0
            except Exception as e:  # noqa: BLE001 — switch on any provider failure
                last_error = e
                continue
        raise RuntimeError(f"All extractors failed: {last_error}")
