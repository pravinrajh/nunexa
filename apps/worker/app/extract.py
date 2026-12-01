"""Stage 3 — rules (T3) first, then AI/heuristic fallback chain."""

from __future__ import annotations

import json
from typing import Any

from .extractors.chain import build_chain
from .extractors.types import FieldDef
from .fingerprint import compute_fingerprint
from . import memory as doc_memory
from .rules_engine import apply_rules, generate_rules_from_extraction


async def run_extraction(
    preview_markdown: str,
    selected_fields: list[dict[str, Any]],
    custom_queries: list[str] | None = None,
    *,
    organization_id: str | None = None,
    template_id: str | None = None,
    template_rules: list[dict[str, Any]] | None = None,
    doc_type: str | None = None,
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

    text = (preview_markdown or "").replace("## Page ", "Page ")
    fingerprint = compute_fingerprint(preview_markdown)
    required = [f.name for f in fields if f.required] or [f.name for f in fields]

    # --- T3: Document Memory / template rules (no AI) ---
    rules: list[dict[str, Any]] = list(template_rules or [])
    mem = doc_memory.lookup_memory(organization_id, fingerprint, template_id)
    if mem and mem.get("rulesJson"):
        try:
            mem_rules = json.loads(mem["rulesJson"])
            if isinstance(mem_rules, list) and mem_rules:
                rules = mem_rules
        except json.JSONDecodeError:
            pass

    if rules:
        ruled = apply_rules(text, rules, required_fields=required)
        if ruled is not None:
            data = dict(ruled)
            confidence = data.pop("_confidence", {}) if isinstance(data.get("_confidence"), dict) else {}
            for attempt in custom_attempts:
                name = attempt["field"]
                found = name in data and data[name] is not None
                attempt["found"] = found
                attempt["value"] = data.get(name)
                attempt["confidence"] = confidence.get(name)
            doc_memory.upsert_memory(
                organization_id=organization_id,
                template_id=template_id,
                fingerprint=fingerprint,
                doc_type=doc_type,
                rules=rules,
                label_map={f.name: f.description for f in fields},
                success=True,
            )
            return {
                "extracted": data,
                "confidence": confidence,
                "provider": "rules",
                "model": "regex-v1",
                "tokens_in": 0,
                "tokens_out": 0,
                "used_fallback": False,
                "custom_attempts": custom_attempts,
                "llm_model_used": "rules:regex-v1",
                "fingerprint": fingerprint,
                "used_rules": True,
                "chain_attempts": [],
            }

    # --- AI / heuristic chain ---
    chain = build_chain()
    result, used_fallback, chain_attempts = await chain.extract(
        text,
        fields,
        instruction=(
            "You are a document field extractor. Return only JSON with the requested "
            "field keys plus optional _confidence map (0..1 per field)."
        ),
    )

    data = dict(result.data)
    confidence = data.pop("_confidence", {}) if isinstance(data.get("_confidence"), dict) else {}
    if not confidence:
        confidence = {k: 0.8 for k, v in data.items() if v is not None}

    for attempt in custom_attempts:
        name = attempt["field"]
        found = name in data and data[name] is not None
        attempt["found"] = found
        attempt["value"] = data.get(name)
        attempt["confidence"] = confidence.get(name)

    # Auto-generate rules for next time
    clean = {k: v for k, v in data.items() if not str(k).startswith("_")}
    new_rules = generate_rules_from_extraction(text, clean)
    if new_rules:
        doc_memory.upsert_memory(
            organization_id=organization_id,
            template_id=template_id,
            fingerprint=fingerprint,
            doc_type=doc_type,
            rules=new_rules,
            label_map={f.name: f.description for f in fields},
            success=True,
        )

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
        "fingerprint": fingerprint,
        "used_rules": False,
        "chain_attempts": chain_attempts,
    }
