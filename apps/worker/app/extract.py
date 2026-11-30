"""Stage 3 — field fill only (AI or heuristic fallback)."""

from __future__ import annotations

import json
from typing import Any

from .extractors.chain import build_chain
from .extractors.types import FieldDef


async def run_extraction(
    preview_markdown: str,
    selected_fields: list[dict[str, Any]],
    custom_queries: list[str] | None = None,
) -> dict[str, Any]:
    fields: list[FieldDef] = []
    for f in selected_fields:
        fields.append(
            FieldDef(
                name=f["name"],
                type=f.get("type"),
                required=bool(f.get("required")),
                description=f.get("description"),
            )
        )
    custom_attempts: list[dict[str, Any]] = []
    for q in custom_queries or []:
        q = (q or "").strip()
        if not q:
            continue
        name = q.lower().replace(" ", "_")
        fields.append(FieldDef(name=name, type="string", description=f"Custom: {q}"))
        custom_attempts.append({"query": q, "field": name})

    if not fields:
        raise ValueError("No fields selected")

    text = preview_markdown or ""
    # Strip markdown headers lightly
    text = text.replace("## Page ", "Page ")

    chain = build_chain()
    result, used_fallback = await chain.extract(
        text,
        fields,
        instruction=(
            "You are a document field extractor. Return only JSON with the requested "
            "field keys plus optional _confidence map (0..1 per field)."
        ),
    )

    data = dict(result.data)
    confidence = data.pop("_confidence", {}) if isinstance(data.get("_confidence"), dict) else {}
    # Attach confidence from nested if model used different shape
    if not confidence:
        confidence = {k: 0.8 for k, v in data.items() if v is not None}

    for attempt in custom_attempts:
        name = attempt["field"]
        found = name in data and data[name] is not None
        attempt["found"] = found
        attempt["value"] = data.get(name)
        attempt["confidence"] = confidence.get(name)

    return {
        "extracted": data,
        "confidence": confidence,
        "provider": result.provider,
        "model": result.model,
        "tokens_in": result.tokens_in,
        "tokens_out": result.tokens_out,
        "used_fallback": used_fallback,
        "custom_attempts": custom_attempts,
        "llm_model_used": f"{result.provider}:{result.model}",
    }
