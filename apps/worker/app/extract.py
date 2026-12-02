"""Stage 3 — rules (T3) first, then AI/heuristic fallback chain.

Rule hierarchy (Phase 4):
1. Published template extractionRulesJson (never overridden by memory)
2. Template-scoped Document Memory (same templateId) — if not quarantined
3. Org Document Memory (templateId null) — if not quarantined
4. General heuristics / Stage 3 LLM chain

Memory updates merge by field; failCount increments on rule miss fall-through.
"""

from __future__ import annotations

import json
from typing import Any

from . import memory as doc_memory
from .confidence import build_confidence_map
from .extractors.chain import build_chain
from .extractors.types import FieldDef
from .fingerprint import compute_fingerprint
from .line_items import extract_line_items
from .prompts import build_extraction_instruction
from .rules_engine import apply_rules, generate_rules_from_extraction, validate_rule_pattern
from .validation import validate_extraction


def _filter_to_requested(
    data: dict[str, Any],
    fields: list[FieldDef],
) -> dict[str, Any]:
    """Drop hallucinated keys not in the selected schema; keep `_` meta keys out of extracted."""
    allowed = {f.name for f in fields}
    out: dict[str, Any] = {}
    for k, v in data.items():
        if str(k).startswith("_"):
            continue
        if k in allowed:
            out[k] = v
    # Ensure every requested field is present (null if missing)
    for f in fields:
        if f.name not in out:
            out[f.name] = None
    return out


def _coerce_types(data: dict[str, Any], fields: list[FieldDef]) -> dict[str, Any]:
    by_name = {f.name: f for f in fields}
    out: dict[str, Any] = {}
    for k, v in data.items():
        f = by_name.get(k)
        if v is None or f is None:
            out[k] = v
            continue
        ftype = (f.type or "string").lower()
        if ftype in {"number", "currency", "float", "integer", "int"}:
            if isinstance(v, (int, float)):
                out[k] = float(v) if ftype != "integer" and ftype != "int" else int(v)
            else:
                try:
                    raw = str(v).replace(",", "").replace("₹", "").replace("INR", "").strip()
                    out[k] = float(raw) if ftype not in {"integer", "int"} else int(float(raw))
                except ValueError:
                    out[k] = v  # preserve; validation will flag
        elif ftype in {"boolean", "bool"}:
            if isinstance(v, bool):
                out[k] = v
            elif str(v).strip().lower() in {"true", "yes", "1"}:
                out[k] = True
            elif str(v).strip().lower() in {"false", "no", "0"}:
                out[k] = False
            else:
                out[k] = v
        else:
            out[k] = v
    return out


def _combine_rules(
    template_rules: list[dict[str, Any]] | None,
    memory_rules: list[dict[str, Any]] | None,
) -> list[dict[str, Any]]:
    """
    Template rules win per field. Memory may only fill fields not covered by template.
    """
    by_field: dict[str, dict[str, Any]] = {}
    for rule in memory_rules or []:
        field = rule.get("field")
        pattern = rule.get("pattern")
        if not field or not pattern or not validate_rule_pattern(pattern):
            continue
        rr = dict(rule)
        rr["provenance"] = rr.get("provenance") or "document_memory"
        by_field[str(field)] = rr
    for rule in template_rules or []:
        field = rule.get("field")
        pattern = rule.get("pattern")
        if not field or not pattern or not validate_rule_pattern(pattern):
            continue
        rr = dict(rule)
        rr["provenance"] = "template"
        by_field[str(field)] = rr  # template overwrites memory for same field
    return list(by_field.values())


async def run_extraction(
    preview_markdown: str,
    selected_fields: list[dict[str, Any]],
    custom_queries: list[str] | None = None,
    *,
    organization_id: str | None = None,
    template_id: str | None = None,
    template_rules: list[dict[str, Any]] | None = None,
    doc_type: str | None = None,
    doc_family: str | None = None,
    line_items_hint: list[dict[str, Any]] | None = None,
    ocr_confidence_cap: float | None = None,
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
    # Skip DocumentMemory when organization_id is None (isolated guest jobs).
    mem_rules: list[dict[str, Any]] = []
    mem = (
        doc_memory.lookup_memory(organization_id, fingerprint, template_id)
        if organization_id
        else None
    )
    memory_tried = False
    if mem and not mem.get("_quarantined") and mem.get("rulesJson"):
        try:
            parsed = json.loads(mem["rulesJson"]) if isinstance(mem["rulesJson"], str) else mem["rulesJson"]
            if isinstance(parsed, list) and parsed:
                mem_rules = parsed
                memory_tried = True
        except (json.JSONDecodeError, TypeError):
            pass

    rules = _combine_rules(template_rules, mem_rules)

    method = "rules"
    used_rules = False
    chain_attempts: list[dict[str, Any]] = []
    used_fallback = False
    provider = "rules"
    model = "regex-v1"
    tokens_in = 0
    tokens_out = 0
    llm_confidence: dict[str, float] | None = None
    data: dict[str, Any] = {}

    if rules:
        ruled = apply_rules(text, rules, required_fields=required)
        if ruled is not None:
            data = dict(ruled)
            raw_conf = data.pop("_confidence", {}) if isinstance(data.get("_confidence"), dict) else {}
            llm_confidence = {k: float(v) for k, v in raw_conf.items()} if raw_conf else None
            used_rules = True
            # Prefer more specific provenance label
            if template_rules:
                method = "template_regex"
            elif mem_rules:
                method = "document_memory"
            else:
                method = "rules"
            if organization_id:
                doc_memory.upsert_memory(
                    organization_id=organization_id,
                    template_id=template_id,
                    fingerprint=fingerprint,
                    doc_type=doc_type,
                    rules=rules,
                    label_map={f.name: f.description for f in fields},
                    success=True,
                )
        elif memory_tried and organization_id:
            # Memory rules were applied but required fields missed → failCount
            doc_memory.record_memory_failure(
                organization_id=organization_id,
                template_id=template_id,
                fingerprint=fingerprint,
            )

    if not used_rules:
        # --- AI / heuristic chain ---
        chain = build_chain()
        instruction = build_extraction_instruction(
            fields=fields,
            doc_type=doc_type,
            doc_family=doc_family,
        )
        result, used_fallback, chain_attempts = await chain.extract(
            text,
            fields,
            instruction=instruction,
        )
        data = dict(result.data)
        raw_conf = data.pop("_confidence", {}) if isinstance(data.get("_confidence"), dict) else {}
        llm_confidence = {k: float(v) for k, v in raw_conf.items()} if raw_conf else None
        provider = result.provider
        model = result.model
        tokens_in = result.tokens_in or 0
        tokens_out = result.tokens_out or 0
        method = "llm" if provider != "heuristic" else "heuristic"

        # Auto-generate rules for next time (tenant-scoped organizations only)
        clean = {k: v for k, v in data.items() if not str(k).startswith("_") and v is not None}
        new_rules = generate_rules_from_extraction(text, clean)
        if new_rules and organization_id:
            doc_memory.upsert_memory(
                organization_id=organization_id,
                template_id=template_id,
                fingerprint=fingerprint,
                doc_type=doc_type,
                rules=new_rules,
                label_map={f.name: f.description for f in fields},
                success=True,
            )

    data = _filter_to_requested(data, fields)
    data = _coerce_types(data, fields)

    # Line items (deterministic heuristic; never invent)
    line_items = list(line_items_hint or [])
    if not line_items:
        line_items = extract_line_items(preview_markdown or text)

    validation = validate_extraction(
        data,
        line_items=line_items,
        doc_family=doc_family or doc_type,
    )

    confidence = build_confidence_map(
        data,
        method=method,
        llm_confidence=llm_confidence,
        validation=validation,
        ocr_page_cap=ocr_confidence_cap,
    )

    for attempt in custom_attempts:
        name = attempt["field"]
        found = name in data and data[name] is not None
        attempt["found"] = found
        attempt["value"] = data.get(name)
        attempt["confidence"] = confidence.get(name)

    # Review-ready evidence stubs (foundation for human-in-the-loop)
    field_evidence = []
    for f in fields:
        val = data.get(f.name)
        field_evidence.append(
            {
                "field_name": f.name,
                "value": val,
                "method": method,
                "confidence": confidence.get(f.name),
                "band": (confidence.get("_meta") or {}).get(f.name, {}).get("band"),
                "needs_review": (confidence.get(f.name) or 0) < 0.65 or val is None and f.required,
                "source_text": None,
                "page_number": None,
            }
        )

    return {
        "extracted": data,
        "confidence": confidence,
        "validation": validation,
        "line_items": line_items,
        "field_evidence": field_evidence,
        "provider": provider,
        "model": model,
        "tokens_in": tokens_in,
        "tokens_out": tokens_out,
        "used_fallback": used_fallback,
        "custom_attempts": custom_attempts,
        "llm_model_used": f"{provider}:{model}" if not used_rules else "rules:regex-v1",
        "fingerprint": fingerprint,
        "used_rules": used_rules,
        "chain_attempts": chain_attempts,
        "extraction_method": method,
    }
