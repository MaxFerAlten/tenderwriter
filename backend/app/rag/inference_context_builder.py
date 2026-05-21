"""Structured prompt context builder for tender inference accumulation."""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.rag.inference_accumulator import (
    AccumulatedEvidence,
    FacetState,
    FacetStatus,
    TenderInferenceAccumulator,
)


@dataclass(frozen=True, slots=True)
class _FacetEvidence:
    facet_key: str
    facet_index: int
    evidence: AccumulatedEvidence


def build_inference_context(
    accumulator: TenderInferenceAccumulator,
    *,
    max_evidence_per_facet: int = 3,
    max_source_chars: int = 1200,
) -> str:
    parts = [
        _build_fact_sheet_block(accumulator),
        _build_coverage_block(accumulator),
        _build_sources_block(
            accumulator,
            max_evidence_per_facet=max_evidence_per_facet,
            max_source_chars=max_source_chars,
        ),
        _build_graph_paths_block(accumulator),
        _build_missing_block(accumulator),
    ]
    return "\n\n".join(parts)


def _build_fact_sheet_block(accumulator: TenderInferenceAccumulator) -> str:
    lines = ["FACT_SHEET_START"]
    if accumulator.facts:
        for fact in accumulator.facts.values():
            evidence = ", ".join(fact.evidence_ids) or "none"
            lines.append(f"{fact.fact_key} = {fact.value} [evidence: {evidence}]")
    else:
        lines.append("facts: none")

    if accumulator.contradictions:
        lines.append("contradictions:")
        for contradiction in accumulator.contradictions:
            evidence = ", ".join(contradiction.get("evidence_ids", []))
            lines.append(
                f"- {contradiction['fact_key']}: {contradiction['old_value']} <> "
                f"{contradiction['new_value']} [evidence: {evidence}]"
            )
    else:
        lines.append("contradictions: none")
    lines.append("FACT_SHEET_END")
    return "\n".join(lines)


def _build_coverage_block(accumulator: TenderInferenceAccumulator) -> str:
    lines = ["COVERAGE_START", f"coverage_score: {accumulator.coverage_score():.2f}"]
    for facet in accumulator.facets.values():
        lines.append(
            f"{facet.key}: {facet.status.value} required={_bool_text(facet.required)} "
            f"confidence={facet.confidence:.2f} evidence={len(facet.evidence_ids)} "
            f"facts={len(facet.fact_keys)} relations={len(facet.relation_ids)}"
        )
    lines.append("COVERAGE_END")
    return "\n".join(lines)


def _build_sources_block(
    accumulator: TenderInferenceAccumulator,
    *,
    max_evidence_per_facet: int,
    max_source_chars: int,
) -> str:
    lines: list[str] = []
    for item in _ordered_evidence(accumulator, max_evidence_per_facet=max_evidence_per_facet):
        evidence = item.evidence
        page = evidence.page_number if evidence.page_number is not None else "?"
        document = evidence.source_document_ref or evidence.document_id or "?"
        text = _compact_text(evidence.text, max_source_chars=max_source_chars)
        lines.append(
            f"SOURCE_START id={evidence.evidence_id} facet={item.facet_key} "
            f"source={evidence.source.value} score={evidence.score:.3f} "
            f"page={page} document={document}\n{text}\nSOURCE_END"
        )
    if not lines:
        lines.append("SOURCE_START id=none facet=none source=none score=0.000 page=? document=?\n"
                     "No accumulated evidence.\nSOURCE_END")
    return "\n\n".join(lines)


def _build_graph_paths_block(accumulator: TenderInferenceAccumulator) -> str:
    lines = ["GRAPH_PATHS_START"]
    has_paths = False
    for facet in accumulator.facets.values():
        for relation_id in facet.relation_ids:
            relation = accumulator.relations.get(relation_id)
            if relation is None:
                continue
            has_paths = True
            path = " -> ".join(relation.path) if relation.path else (
                f"{relation.source_node} -> {relation.relation_type} -> {relation.target_node}"
            )
            evidence = ", ".join(relation.evidence_ids) or "none"
            lines.append(
                f"{facet.key}: {path} "
                f"[evidence: {evidence} confidence: {relation.confidence:.2f}]"
            )
    if not has_paths:
        lines.append("paths: none")
    lines.append("GRAPH_PATHS_END")
    return "\n".join(lines)


def _build_missing_block(accumulator: TenderInferenceAccumulator) -> str:
    lines = ["MISSING_START"]
    missing_lines = []
    for facet in accumulator.facets.values():
        if not facet.required:
            continue
        if facet.status in {FacetStatus.PENDING, FacetStatus.MISSING}:
            reason = facet.missing_reason or "gap not resolved"
            missing_lines.append(f"{facet.key}: {facet.status.value} - {reason}")
        elif facet.missing_reason:
            missing_lines.append(f"{facet.key}: {facet.status.value} - {facet.missing_reason}")
    lines.extend(missing_lines or ["missing: none"])
    lines.append("MISSING_END")
    return "\n".join(lines)


def _ordered_evidence(
    accumulator: TenderInferenceAccumulator,
    *,
    max_evidence_per_facet: int,
) -> list[_FacetEvidence]:
    ordered: list[_FacetEvidence] = []
    for facet_index, facet in enumerate(accumulator.facets.values()):
        ids = _facet_evidence_ids(accumulator, facet)
        facet_items = [
            _FacetEvidence(facet.key, facet_index, accumulator.evidence[evidence_id])
            for evidence_id in ids
            if evidence_id in accumulator.evidence
        ]
        facet_items.sort(key=lambda item: (-item.evidence.score, item.evidence.evidence_id))
        ordered.extend(facet_items[:max_evidence_per_facet])
    ordered.sort(
        key=lambda item: (
            item.facet_index,
            -item.evidence.score,
            item.evidence.evidence_id,
        )
    )
    return ordered


def _facet_evidence_ids(
    accumulator: TenderInferenceAccumulator,
    facet: FacetState,
) -> list[str]:
    ids = list(facet.evidence_ids)
    for fact_key in facet.fact_keys:
        fact = accumulator.facts.get(fact_key)
        if fact is not None:
            ids.extend(fact.evidence_ids)
    for relation_id in facet.relation_ids:
        relation = accumulator.relations.get(relation_id)
        if relation is not None:
            ids.extend(relation.evidence_ids)
    return list(dict.fromkeys(ids))


def _compact_text(value: str, *, max_source_chars: int) -> str:
    cleaned = re.sub(r"\s+", " ", str(value or "")).strip()
    if len(cleaned) <= max_source_chars:
        return cleaned
    return f"{cleaned[: max_source_chars - 3].rstrip()}..."


def _bool_text(value: bool) -> str:
    return "true" if value else "false"
