"""Gap detection and second-pass planning for tender inference."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass

from app.rag.inference_accumulator import (
    FacetState,
    FacetStatus,
    InferenceStep,
    TenderInferenceAccumulator,
)
from app.rag.inference_facets import (
    InferenceFacetDefinition,
    build_inference_facet_definitions,
)

DEFAULT_MIN_EVIDENCE_BY_FACET: dict[str, int] = {
    "identification": 1,
    "cig_lots": 1,
    "amounts": 1,
    "duration": 1,
    "deadlines": 1,
    "platform": 1,
    "scoring": 1,
    "certifications": 1,
    "sla_penalties": 1,
    "documents": 1,
}

GRAPH_FORCED_GAP_FACETS = frozenset(
    {
        "certifications",
        "documents",
        "scoring",
        "sla_penalties",
    }
)


@dataclass(frozen=True, slots=True)
class InferenceGap:
    facet_key: str
    label: str
    status: FacetStatus
    reason: str
    evidence_count: int
    required_evidence_count: int
    generated_queries: tuple[str, ...]
    preferred_retrievers: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class SecondPassPlan:
    activated: bool
    coverage_score: float
    min_coverage: float
    gaps: tuple[InferenceGap, ...]


def build_second_pass_plan(
    accumulator: TenderInferenceAccumulator,
    *,
    min_coverage: float = 0.85,
    min_evidence_by_facet: Mapping[str, int] | None = None,
    definitions: Mapping[str, InferenceFacetDefinition] | None = None,
) -> SecondPassPlan:
    coverage_score = accumulator.coverage_score()
    gaps = detect_inference_gaps(
        accumulator,
        min_evidence_by_facet=min_evidence_by_facet,
        definitions=definitions,
    )
    return SecondPassPlan(
        activated=bool(gaps) and (coverage_score < min_coverage or _has_quality_gap(gaps)),
        coverage_score=coverage_score,
        min_coverage=min_coverage,
        gaps=tuple(gaps),
    )


def detect_inference_gaps(
    accumulator: TenderInferenceAccumulator,
    *,
    min_evidence_by_facet: Mapping[str, int] | None = None,
    definitions: Mapping[str, InferenceFacetDefinition] | None = None,
) -> list[InferenceGap]:
    available_definitions = definitions or build_inference_facet_definitions()
    min_evidence = dict(DEFAULT_MIN_EVIDENCE_BY_FACET)
    min_evidence.update(dict(min_evidence_by_facet or {}))

    gaps: list[InferenceGap] = []
    for facet in accumulator.facets.values():
        if not facet.required or facet.status == FacetStatus.NOT_APPLICABLE:
            continue

        required_count = max(1, int(min_evidence.get(facet.key, 1)))
        evidence_count = _facet_evidence_count(accumulator, facet)
        reason = _gap_reason(facet, evidence_count, required_count)
        if reason is None:
            continue

        definition = available_definitions.get(facet.key)
        gaps.append(
            InferenceGap(
                facet_key=facet.key,
                label=facet.label,
                status=facet.status,
                reason=reason,
                evidence_count=evidence_count,
                required_evidence_count=required_count,
                generated_queries=_gap_queries(facet, definition),
                preferred_retrievers=_gap_retrievers(facet.key, definition),
            )
        )
    return gaps


def record_gap_retrieval_steps(
    accumulator: TenderInferenceAccumulator,
    plan: SecondPassPlan,
) -> None:
    for gap in plan.gaps:
        retriever = gap.preferred_retrievers[0] if gap.preferred_retrievers else None
        for query in gap.generated_queries:
            accumulator.add_step(
                InferenceStep(
                    index=len(accumulator.steps),
                    action="gap_retrieval",
                    facet_key=gap.facet_key,
                    query=query,
                    retriever=retriever,
                    notes={
                        "reason": gap.reason,
                        "evidence_count": gap.evidence_count,
                        "required_evidence_count": gap.required_evidence_count,
                    },
                )
            )


def mark_residual_gaps(
    accumulator: TenderInferenceAccumulator,
    gaps: Iterable[InferenceGap],
    *,
    reason: str,
) -> None:
    for gap in gaps:
        facet = accumulator.facets[gap.facet_key]
        if _facet_evidence_count(accumulator, facet) == 0 and not facet.fact_keys:
            accumulator.mark_missing(gap.facet_key, reason)
        else:
            facet.missing_reason = reason


def _has_quality_gap(gaps: Iterable[InferenceGap]) -> bool:
    return any(gap.reason == "insufficient_evidence" for gap in gaps)


def _gap_reason(
    facet: FacetState,
    evidence_count: int,
    required_count: int,
) -> str | None:
    if facet.status in {FacetStatus.PENDING, FacetStatus.MISSING}:
        return "missing"
    if facet.status in {FacetStatus.PARTIAL, FacetStatus.COVERED} and (
        evidence_count < required_count
    ):
        return "insufficient_evidence"
    return None


def _facet_evidence_count(
    accumulator: TenderInferenceAccumulator,
    facet: FacetState,
) -> int:
    evidence_ids = set(facet.evidence_ids)
    for fact_key in facet.fact_keys:
        fact = accumulator.facts.get(fact_key)
        if fact is not None:
            evidence_ids.update(fact.evidence_ids)
    for relation_id in facet.relation_ids:
        relation = accumulator.relations.get(relation_id)
        if relation is not None:
            evidence_ids.update(relation.evidence_ids)
    return len(evidence_ids)


def _gap_queries(
    facet: FacetState,
    definition: InferenceFacetDefinition | None,
) -> tuple[str, ...]:
    queries = (
        tuple(definition.query_variants)
        if definition is not None
        else tuple(facet.query_variants)
    )
    if queries:
        return _unique(queries)
    return (facet.label,)


def _gap_retrievers(
    facet_key: str,
    definition: InferenceFacetDefinition | None,
) -> tuple[str, ...]:
    retrievers = (
        tuple(definition.preferred_retrievers)
        if definition is not None
        else ("dense", "sparse", "graph")
    )
    if facet_key in GRAPH_FORCED_GAP_FACETS:
        return _force_first("graph", retrievers)
    return retrievers


def _force_first(value: str, values: Iterable[str]) -> tuple[str, ...]:
    remaining = [candidate for candidate in values if candidate != value]
    return (value, *remaining)


def _unique(values: Iterable[str]) -> tuple[str, ...]:
    seen: set[str] = set()
    unique_values: list[str] = []
    for value in values:
        cleaned = " ".join(str(value or "").split())
        if not cleaned:
            continue
        key = cleaned.casefold()
        if key in seen:
            continue
        seen.add(key)
        unique_values.append(cleaned)
    return tuple(unique_values)
