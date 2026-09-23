"""Facet planning helpers for tender inference accumulation."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass, replace

from app.rag.inference_accumulator import TenderInferenceAccumulator
from app.rag.planningcoverage import (
    PLANNING_COVERAGE_SLOTS,
    PlanningCoverageSlot,
    query_is_tender_like,
)

DEFAULT_REQUIRED_FACET_KEYS = frozenset(PLANNING_COVERAGE_SLOTS)

ENGINE_REQUIRED_FACET_KEYS = frozenset(
    {
        "identification",
        "cig_lots",
        "amounts",
        "duration",
        "deadlines",
        "requirements",
        "sla_penalties",
        "documents",
    }
)

GRAPH_PREFERRED_FACET_KEYS = frozenset(
    {
        "certifications",
        "documents",
        "platform",
        "scoring",
        "sla_penalties",
    }
)

SPARSE_PREFERRED_FACET_KEYS = frozenset(
    {
        "amounts",
        "cig_lots",
        "deadlines",
        "duration",
        "identification",
    }
)

FACET_ONTOLOGY_DOMAINS: dict[str, tuple[str, ...]] = {
    "identification": ("amministrativo",),
    "cig_lots": ("amministrativo", "contrattuale"),
    "amounts": ("economico_finanziario", "contrattuale"),
    "duration": ("contrattuale",),
    "deadlines": ("contrattuale",),
    "platform": ("amministrativo",),
    "scoring": ("tecnico", "economico_finanziario"),
    "certifications": ("tecnico", "compliance"),
    "sla_penalties": ("contrattuale",),
    "documents": ("amministrativo",),
}


@dataclass(frozen=True, slots=True)
class InferenceFacetDefinition:
    key: str
    label: str
    required_for_broad_tender_query: bool
    required: bool
    trigger_terms: tuple[str, ...]
    query_variants: tuple[str, ...]
    evidence_terms: tuple[str, ...]
    preferred_retrievers: tuple[str, ...]
    ontology_domains: tuple[str, ...]


def build_inference_facet_definitions(
    slots: Mapping[str, PlanningCoverageSlot] | None = None,
) -> dict[str, InferenceFacetDefinition]:
    source_slots = slots or PLANNING_COVERAGE_SLOTS
    return {
        key: InferenceFacetDefinition(
            key=slot.key,
            label=slot.label,
            required_for_broad_tender_query=key in DEFAULT_REQUIRED_FACET_KEYS,
            required=key in DEFAULT_REQUIRED_FACET_KEYS,
            trigger_terms=tuple(slot.trigger_terms),
            query_variants=tuple(slot.queries),
            evidence_terms=tuple(slot.evidence_terms),
            preferred_retrievers=_preferred_retrievers_for_facet(key),
            ontology_domains=FACET_ONTOLOGY_DOMAINS.get(key, ()),
        )
        for key, slot in source_slots.items()
    }


def plan_inference_facets(
    query: str,
    *,
    broad: bool = False,
    enabled_keys: Iterable[str] | None = None,
    definitions: Mapping[str, InferenceFacetDefinition] | None = None,
) -> list[InferenceFacetDefinition]:
    available_definitions = definitions or build_inference_facet_definitions()
    enabled = set(enabled_keys) if enabled_keys is not None else set(available_definitions)
    normalized_query = _normalized_text(query)

    if broad:
        return [
            facet
            for key, facet in available_definitions.items()
            if key in enabled and facet.required_for_broad_tender_query
        ]

    return [
        facet
        for key, facet in available_definitions.items()
        if key in enabled and _facet_matches_query(facet, normalized_query)
    ]


def register_facets_on_accumulator(
    accumulator: TenderInferenceAccumulator,
    facets: Iterable[InferenceFacetDefinition],
    *,
    required_keys: Iterable[str] | None = None,
) -> None:
    required = set(required_keys) if required_keys is not None else None
    for facet in facets:
        accumulator.register_facet(
            key=facet.key,
            label=facet.label,
            required=(
                facet.key in required
                if required is not None
                else facet.required_for_broad_tender_query
            ),
            query_variants=list(facet.query_variants),
        )


def default_tender_facets(query: str) -> tuple[InferenceFacetDefinition, ...]:
    tender_like = query_is_tender_like(query)
    return tuple(
        replace(
            facet,
            required=tender_like and key in ENGINE_REQUIRED_FACET_KEYS,
        )
        for key, facet in build_inference_facet_definitions().items()
    )


def _preferred_retrievers_for_facet(key: str) -> tuple[str, ...]:
    if key in GRAPH_PREFERRED_FACET_KEYS:
        return ("graph", "graphify", "dense", "sparse")
    if key in SPARSE_PREFERRED_FACET_KEYS:
        return ("sparse", "dense", "graph")
    return ("dense", "sparse", "graph")


def _facet_matches_query(facet: InferenceFacetDefinition, normalized_query: str) -> bool:
    return any(_normalized_text(term) in normalized_query for term in facet.trigger_terms)


def _normalized_text(value: str) -> str:
    return " ".join(str(value or "").casefold().split())
