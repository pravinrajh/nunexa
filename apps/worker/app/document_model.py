"""
Internal document representation for layout-aware extraction (Phase 4).

Stages 0–2 populate this structure; Stage 3 may consume flattened text plus
field evidence without calling AI for layout.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any


@dataclass
class BBox:
    x0: float = 0.0
    y0: float = 0.0
    x1: float = 0.0
    y1: float = 0.0

    def to_dict(self) -> dict[str, float]:
        return {"x0": self.x0, "y0": self.y0, "x1": self.x1, "y1": self.y1}


@dataclass
class TextBlock:
    text: str
    page_number: int
    block_index: int = 0
    bbox: BBox | None = None
    ocr_confidence: float | None = None
    reading_order: int = 0

    def to_dict(self) -> dict[str, Any]:
        d: dict[str, Any] = {
            "text": self.text,
            "page_number": self.page_number,
            "block_index": self.block_index,
            "reading_order": self.reading_order,
            "ocr_confidence": self.ocr_confidence,
        }
        if self.bbox:
            d["bbox"] = self.bbox.to_dict()
        return d


@dataclass
class TableCell:
    text: str
    row: int
    col: int
    page_number: int

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class TableStructure:
    page_number: int
    headers: list[str] = field(default_factory=list)
    rows: list[list[str]] = field(default_factory=list)
    source: str = "heuristic"

    def to_dict(self) -> dict[str, Any]:
        return {
            "page_number": self.page_number,
            "headers": self.headers,
            "rows": self.rows,
            "source": self.source,
        }


@dataclass
class FieldEvidence:
    field_name: str
    value: Any
    page_number: int | None = None
    source_text: str | None = None
    method: str | None = None
    confidence: float | None = None
    bbox: BBox | None = None

    def to_dict(self) -> dict[str, Any]:
        d: dict[str, Any] = {
            "field_name": self.field_name,
            "value": self.value,
            "page_number": self.page_number,
            "source_text": self.source_text,
            "method": self.method,
            "confidence": self.confidence,
        }
        if self.bbox:
            d["bbox"] = self.bbox.to_dict()
        return d


@dataclass
class PageModel:
    page_number: int
    text: str
    needs_ocr: bool = False
    blocks: list[TextBlock] = field(default_factory=list)
    tables: list[TableStructure] = field(default_factory=list)
    pipeline_tier: str = "T0"
    reasons: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "page_number": self.page_number,
            "text": self.text,
            "needs_ocr": self.needs_ocr,
            "blocks": [b.to_dict() for b in self.blocks],
            "tables": [t.to_dict() for t in self.tables],
            "pipeline_tier": self.pipeline_tier,
            "reasons": self.reasons,
        }


@dataclass
class ParsedDocument:
    """Canonical internal representation across Stages 0–2."""

    source_type: str
    capture_source: str
    doc_type: str = "unknown"
    doc_family: str = "unknown"
    doc_type_confidence: float = 0.0
    uncertain: bool = True
    page_count: int = 0
    billable_pages: int = 0
    ocr_engine: str = "none"
    pages: list[PageModel] = field(default_factory=list)
    key_value_candidates: list[FieldEvidence] = field(default_factory=list)
    line_items: list[dict[str, Any]] = field(default_factory=list)
    classifier_evidence: list[dict[str, Any]] = field(default_factory=list)
    classifier_version: str = ""
    metadata: dict[str, Any] = field(default_factory=dict)

    def preview_markdown(self) -> str:
        parts: list[str] = []
        for p in self.pages:
            parts.append(f"## Page {p.page_number}\n\n{p.text or '_(empty)_'}")
        if not parts:
            return ""
        return "\n\n".join(parts)

    def flat_text(self) -> str:
        return "\n\n".join(p.text for p in self.pages if p.text)

    def to_classification_dict(self) -> dict[str, Any]:
        return {
            "source_type": self.source_type,
            "capture_source": self.capture_source,
            "doc_type": self.doc_type,
            "doc_family": self.doc_family,
            "doc_type_confidence": self.doc_type_confidence,
            "uncertain": self.uncertain,
            "page_count": self.page_count,
            "ocr_page_count": sum(1 for p in self.pages if p.needs_ocr),
            "billable_pages": self.billable_pages,
            "classifier_version": self.classifier_version,
            "evidence": self.classifier_evidence,
            "line_item_count": len(self.line_items),
            "pages": [
                {
                    "page_number": p.page_number,
                    "needs_ocr": p.needs_ocr,
                    "reasons": p.reasons,
                    "pipeline_tier": p.pipeline_tier,
                    "block_count": len(p.blocks),
                    "table_count": len(p.tables),
                    "layout": {
                        "column_count": 1,
                        "is_complex": bool(p.tables) or "table-likely" in p.reasons,
                        "reasons": p.reasons,
                    },
                }
                for p in self.pages
            ],
            **self.metadata,
        }

    def to_dict(self) -> dict[str, Any]:
        return {
            "classification": self.to_classification_dict(),
            "preview_markdown": self.preview_markdown(),
            "page_count": self.page_count,
            "billable_pages": self.billable_pages,
            "ocr_engine": self.ocr_engine,
            "line_items": self.line_items,
            "key_value_candidates": [k.to_dict() for k in self.key_value_candidates],
            "pages": [p.to_dict() for p in self.pages],
        }
