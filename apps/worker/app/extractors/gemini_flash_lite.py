"""
Primary Stage 3 adapter — Gemini Flash-Lite.
Secret: GEMINI_API_KEY (env / Secret Manager). Never log or persist the key.
"""

from __future__ import annotations

import json
import os
from typing import Any

from .types import ExtractResult, FieldDef

# Model id locked for first token; change only via decision log.
PRIMARY_MODEL = "gemini-2.5-flash-lite"


class GeminiFlashLiteExtractor:
    provider = "gemini"

    def __init__(self, api_key: str | None = None, model: str = PRIMARY_MODEL) -> None:
        self._api_key = api_key or os.environ.get("GEMINI_API_KEY")
        self._model = model
        if not self._api_key:
            raise RuntimeError("GEMINI_API_KEY is not set")

    async def extract(
        self,
        text: str,
        fields: list[FieldDef],
        instruction: str | None = None,
    ) -> ExtractResult:
        # Implementation lands in P2/P3 — contract frozen now.
        # Call Gemini with: text + field list + short instruction → JSON only.
        raise NotImplementedError(
            "GeminiFlashLiteExtractor.extract — wire Google GenAI SDK in P2; "
            f"model={self._model}"
        )


def field_list_for_prompt(fields: list[FieldDef]) -> list[dict[str, Any]]:
    return [
        {
            "name": f.name,
            "type": f.type,
            "required": f.required,
            "description": f.description,
        }
        for f in fields
    ]


def parse_json_object(raw: str) -> dict[str, Any]:
    raw = raw.strip()
    if raw.startswith("```"):
        raw = raw.strip("`")
        if raw.startswith("json"):
            raw = raw[4:].strip()
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError("model returned non-object JSON")
    return data
