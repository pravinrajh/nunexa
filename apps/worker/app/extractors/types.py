"""
Stage 3 field extractors — FROZEN contract (see product-spec/brd/AI-EXTRACTION-LOCKED.md).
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
    ) -> tuple[ExtractResult, bool, list[dict[str, Any]]]:
        last_error: Exception | None = None
        attempts: list[dict[str, Any]] = []
        for i, extractor in enumerate(self.extractors):
            try:
                result = await extractor.extract(text, fields, instruction)
                if not result.data:
                    raise ValueError(f"{extractor.provider}: empty JSON")
                attempts.append(
                    {
                        "provider": result.provider,
                        "model": result.model,
                        "ok": True,
                        "tokens_in": result.tokens_in,
                        "tokens_out": result.tokens_out,
                    }
                )
                return result, i > 0, attempts
            except Exception as e:  # noqa: BLE001
                last_error = e
                attempts.append(
                    {
                        "provider": getattr(extractor, "provider", "?"),
                        "ok": False,
                        "error": str(e)[:200],
                    }
                )
                continue
        raise RuntimeError(f"All extractors failed: {last_error}")
