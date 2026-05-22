"""Facet definitions derived from planning coverage slots."""

from __future__ import annotations

from dataclasses import dataclass

from app.rag.planningcoverage import PLANNING_COVERAGE_SLOTS, query_is_tender_like


@dataclass(frozen=True, slots=True)
class InferenceFacetDefinition:
    key: str
    label: str
    required: bool
    query_variants: tuple[str, ...]
    preferred_retrievers: tuple[str, ...]


COMPLEX_GRAPH_FACETS = {
    "requirements",
    "sla_penalties",
    "certifications",
    "documents",
    "subcontracting_rti",
    "governance",
}


def default_tender_facets(query: str) -> tuple[InferenceFacetDefinition, ...]:
    tender_like = query_is_tender_like(query)
    facets: list[InferenceFacetDefinition] = []
    for key, slot in PLANNING_COVERAGE_SLOTS.items():
        required = tender_like and key in {
            "identification",
            "cig_lots",
            "amounts",
            "duration",
            "deadlines",
            "requirements",
            "sla_penalties",
            "documents",
        }
        preferred = (
            ("graph", "sparse", "dense")
            if key in COMPLEX_GRAPH_FACETS
            else ("sparse", "dense", "graph")
        )
        facets.append(
            InferenceFacetDefinition(
                key=key,
                label=slot.label,
                required=required,
                query_variants=tuple(slot.queries),
                preferred_retrievers=preferred,
            )
        )
    return tuple(facets)
