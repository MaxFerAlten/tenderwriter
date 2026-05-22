"""Inference accumulator ledger for multi-pass tender retrieval."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import StrEnum
from typing import Any


class FacetStatus(StrEnum):
    PENDING = "pending"
    COVERED = "covered"
    PARTIAL = "partial"
    MISSING = "missing"
    CONFLICT = "conflict"
    NOT_APPLICABLE = "not_applicable"


class EvidenceSource(StrEnum):
    DENSE = "dense"
    SPARSE = "sparse"
    GRAPH = "graph"
    GRAPHIFY = "graphify"
    FACT_SHEET = "fact_sheet"
    REALITY_EXTRACTOR = "reality_extractor"


@dataclass(slots=True)
class AccumulatedEvidence:
    evidence_id: str
    source: EvidenceSource
    text: str
    score: float
    tender_id: int | None = None
    document_id: int | None = None
    chunk_index: int | None = None
    page_number: int | None = None
    source_document_ref: str | None = None
    section_title: str | None = None
    ontology_domain: str | None = None
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True)
class AccumulatedFact:
    fact_key: str
    facet_key: str
    value: str
    normalized_value: str | None
    confidence: float
    evidence_ids: list[str]
    is_numeric_or_identifier: bool = False
    conflict_group: str | None = None
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True)
class AccumulatedRelation:
    relation_id: str
    source_node: str
    target_node: str
    relation_type: str
    confidence: float
    evidence_ids: list[str]
    path: list[str] = field(default_factory=list)
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True)
class FacetState:
    key: str
    label: str
    required: bool
    status: FacetStatus = FacetStatus.PENDING
    query_variants: list[str] = field(default_factory=list)
    evidence_ids: list[str] = field(default_factory=list)
    fact_keys: list[str] = field(default_factory=list)
    relation_ids: list[str] = field(default_factory=list)
    missing_reason: str | None = None
    confidence: float = 0.0


@dataclass(slots=True)
class InferenceStep:
    index: int
    action: str
    facet_key: str | None
    query: str | None
    retriever: str | None
    produced_evidence_ids: list[str] = field(default_factory=list)
    produced_fact_keys: list[str] = field(default_factory=list)
    notes: dict[str, Any] = field(default_factory=dict)


class TenderInferenceAccumulator:
    def __init__(self, tender_id: int | None, user_query: str, language: str = "it") -> None:
        self.tender_id = tender_id
        self.user_query = user_query
        self.language = language
        self.facets: dict[str, FacetState] = {}
        self.evidence: dict[str, AccumulatedEvidence] = {}
        self.facts: dict[str, AccumulatedFact] = {}
        self.relations: dict[str, AccumulatedRelation] = {}
        self.steps: list[InferenceStep] = []
        self.contradictions: list[dict[str, Any]] = []

    def register_facet(
        self,
        key: str,
        label: str,
        *,
        required: bool,
        query_variants: list[str],
    ) -> None:
        self.facets[key] = FacetState(
            key=key,
            label=label,
            required=required,
            query_variants=list(query_variants),
        )

    def add_evidence(self, facet_key: str, evidence: AccumulatedEvidence) -> None:
        self.evidence[evidence.evidence_id] = evidence
        facet = self.facets[facet_key]
        if evidence.evidence_id not in facet.evidence_ids:
            facet.evidence_ids.append(evidence.evidence_id)
        if facet.status in {FacetStatus.PENDING, FacetStatus.MISSING}:
            facet.status = FacetStatus.PARTIAL
        facet.confidence = max(facet.confidence, evidence.score)

    def add_fact(self, fact: AccumulatedFact) -> None:
        existing = self.facts.get(fact.fact_key)
        if existing and existing.normalized_value != fact.normalized_value:
            evidence_ids = sorted(set(existing.evidence_ids + fact.evidence_ids))
            self.contradictions.append(
                {
                    "fact_key": fact.fact_key,
                    "old_value": existing.value,
                    "new_value": fact.value,
                    "facet_key": fact.facet_key,
                    "evidence_ids": evidence_ids,
                }
            )
            self.facets[fact.facet_key].status = FacetStatus.CONFLICT
            return

        self.facts[fact.fact_key] = fact
        facet = self.facets[fact.facet_key]
        if fact.fact_key not in facet.fact_keys:
            facet.fact_keys.append(fact.fact_key)
        if facet.status != FacetStatus.CONFLICT:
            facet.status = FacetStatus.COVERED
            facet.missing_reason = None

    def add_relation(self, facet_key: str, relation: AccumulatedRelation) -> None:
        self.relations[relation.relation_id] = relation
        facet = self.facets[facet_key]
        if relation.relation_id not in facet.relation_ids:
            facet.relation_ids.append(relation.relation_id)
        if facet.status in {FacetStatus.PENDING, FacetStatus.MISSING}:
            facet.status = FacetStatus.PARTIAL

    def add_step(self, step: InferenceStep) -> None:
        self.steps.append(step)

    def mark_missing(self, facet_key: str, reason: str) -> None:
        facet = self.facets[facet_key]
        if not facet.evidence_ids and not facet.fact_keys and not facet.relation_ids:
            facet.status = FacetStatus.MISSING
            facet.missing_reason = reason

    def coverage_score(self) -> float:
        required = [facet for facet in self.facets.values() if facet.required]
        if not required:
            return 1.0
        covered = [
            facet
            for facet in required
            if facet.status
            in {FacetStatus.COVERED, FacetStatus.PARTIAL, FacetStatus.NOT_APPLICABLE}
        ]
        return round(len(covered) / len(required), 4)

    def missing_required_facets(self) -> list[FacetState]:
        return [
            facet
            for facet in self.facets.values()
            if facet.required and facet.status in {FacetStatus.PENDING, FacetStatus.MISSING}
        ]

    def critical_missing(self) -> bool:
        critical = {
            "identification",
            "amounts",
            "duration",
            "deadlines",
            "requirements",
            "sla_penalties",
        }
        return any(
            self.facets[key].status in {FacetStatus.PENDING, FacetStatus.MISSING}
            for key in critical
            if key in self.facets
        )

    def is_ready_for_generation(self, min_coverage: float = 0.85) -> bool:
        return self.coverage_score() >= min_coverage and not self.critical_missing()

    def coverage_payload(self) -> dict[str, Any]:
        return {
            "score": self.coverage_score(),
            "facets": [
                {
                    "key": facet.key,
                    "label": facet.label,
                    "status": facet.status.value,
                    "required": facet.required,
                    "confidence": facet.confidence,
                    "evidence_count": len(facet.evidence_ids),
                    "fact_count": len(facet.fact_keys),
                    "relation_count": len(facet.relation_ids),
                    "missing_reason": facet.missing_reason,
                }
                for facet in self.facets.values()
            ],
            "missing_required_facets": [
                facet.key for facet in self.missing_required_facets()
            ],
            "contradictions": list(self.contradictions),
        }
