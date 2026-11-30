"""
Primary Stage 3 adapter — Gemini Flash-Lite.
Secret: GEMINI_API_KEY. Never log or persist the key.
"""

from __future__ import annotations

import json
import os
import re
from typing import Any

from .types import ExtractResult, FieldDef

PRIMARY_MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash-lite")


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
        import google.generativeai as genai

        genai.configure(api_key=self._api_key)
        model = genai.GenerativeModel(self._model)

        field_lines = "\n".join(
            f"- {f.name} ({f.type or 'string'}{', required' if f.required else ''})"
            + (f": {f.description}" if f.description else "")
            for f in fields
        )
        system = instruction or (
            "Extract only the listed fields from the document text. "
            "Return a single JSON object. Use null for missing values. "
            "Also include _confidence as an object of field→0..1 scores."
        )
        prompt = (
            f"{system}\n\nFields:\n{field_lines}\n\n"
            f"Document text:\n{text[:120000]}\n\n"
            "JSON only, no markdown fences."
        )

        try:
            response = await model.generate_content_async(
                prompt,
                generation_config={"temperature": 0.1, "response_mime_type": "application/json"},
            )
        except TypeError:
            # Older SDK may not support response_mime_type
            response = await model.generate_content_async(prompt)

        raw = (getattr(response, "text", None) or "").strip()
        if not raw:
            raise ValueError("gemini: empty response")

        data = parse_json_object(raw)
        usage = getattr(response, "usage_metadata", None)
        tokens_in = getattr(usage, "prompt_token_count", None) if usage else None
        tokens_out = getattr(usage, "candidates_token_count", None) if usage else None

        return ExtractResult(
            data=data,
            provider=self.provider,
            model=self._model,
            tokens_in=tokens_in,
            tokens_out=tokens_out,
        )


def parse_json_object(raw: str) -> dict[str, Any]:
    raw = raw.strip()
    if raw.startswith("```"):
        raw = re.sub(r"^```(?:json)?\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw)
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError("model returned non-object JSON")
    return data
