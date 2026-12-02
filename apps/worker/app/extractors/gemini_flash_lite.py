"""
Primary Stage 3 adapter — Gemini Flash-Lite.

Supports both:
- google-genai (preferred, maintained SDK)
- google-generativeai (legacy fallback)

Secret: GEMINI_API_KEY. Never log or persist the key.
Model name is always from GEMINI_MODEL / constructor — never hardcoded in pipeline.
"""

from __future__ import annotations

import json
import logging
import os
import re
from typing import Any

from .types import ExtractResult, FieldDef

log = logging.getLogger("nunexa.extractors.gemini")

PRIMARY_MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash-lite")
MAX_RETRIES = int(os.environ.get("GEMINI_MAX_RETRIES", "2"))


class GeminiFlashLiteExtractor:
    provider = "gemini"

    def __init__(self, api_key: str | None = None, model: str | None = None) -> None:
        self._api_key = api_key or os.environ.get("GEMINI_API_KEY")
        self._model = model or PRIMARY_MODEL
        if not self._api_key:
            raise RuntimeError("GEMINI_API_KEY is not set")
        self._sdk = self._detect_sdk()

    def _detect_sdk(self) -> str:
        prefer = (os.environ.get("GEMINI_SDK") or "auto").strip().lower()
        if prefer in {"genai", "google-genai", "new"}:
            try:
                import google.genai  # noqa: F401

                return "google-genai"
            except ImportError as e:
                raise RuntimeError("GEMINI_SDK=google-genai but package not installed") from e
        if prefer in {"generativeai", "legacy", "google-generativeai"}:
            return "google-generativeai"
        # auto
        try:
            import google.genai  # noqa: F401

            return "google-genai"
        except ImportError:
            return "google-generativeai"

    async def extract(
        self,
        text: str,
        fields: list[FieldDef],
        instruction: str | None = None,
    ) -> ExtractResult:
        from ..prompts import build_user_document_prompt

        field_lines = "\n".join(
            f"- {f.name} ({f.type or 'string'}{', required' if f.required else ''})"
            + (f": {f.description}" if f.description else "")
            for f in fields
        )
        system = instruction or (
            "Extract only the listed fields from the document text. "
            "Return a single JSON object. Use null for missing values. "
            "Never invent identifiers, dates, or amounts. "
            "Also include _confidence as an object of field→0..1 scores.\n\n"
            f"Fields:\n{field_lines}"
        )
        prompt = build_user_document_prompt(system, text)

        last_err: Exception | None = None
        for attempt in range(max(1, MAX_RETRIES + 1)):
            try:
                if self._sdk == "google-genai":
                    return await self._extract_genai(prompt)
                return await self._extract_legacy(prompt)
            except Exception as e:  # noqa: BLE001
                last_err = e
                msg = str(e).lower()
                retryable = any(
                    x in msg
                    for x in ("timeout", "rate", "429", "503", "unavailable", "resource exhausted")
                )
                if not retryable or attempt >= MAX_RETRIES:
                    raise
                log.warning("gemini attempt %s failed (%s); retrying", attempt + 1, str(e)[:120])
        raise RuntimeError(f"gemini failed: {last_err}")

    async def _extract_genai(self, prompt: str) -> ExtractResult:
        import asyncio

        from google import genai
        from google.genai import types

        client = genai.Client(api_key=self._api_key)

        def _call() -> Any:
            return client.models.generate_content(
                model=self._model,
                contents=prompt,
                config=types.GenerateContentConfig(
                    temperature=0.1,
                    response_mime_type="application/json",
                ),
            )

        try:
            response = await asyncio.to_thread(_call)
        except TypeError:
            # Older google-genai without response_mime_type
            def _call_plain() -> Any:
                return client.models.generate_content(model=self._model, contents=prompt)

            response = await asyncio.to_thread(_call_plain)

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

    async def _extract_legacy(self, prompt: str) -> ExtractResult:
        import google.generativeai as genai

        genai.configure(api_key=self._api_key)
        model = genai.GenerativeModel(self._model)

        try:
            response = await model.generate_content_async(
                prompt,
                generation_config={"temperature": 0.1, "response_mime_type": "application/json"},
            )
        except TypeError:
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
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as e:
        raise ValueError(f"gemini: malformed JSON: {e}") from e
    if not isinstance(data, dict):
        raise ValueError("model returned non-object JSON")
    return data
