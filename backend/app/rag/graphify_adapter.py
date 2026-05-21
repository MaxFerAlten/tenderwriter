"""Graphify graph.json adapter for TenderWriter graph enrichment."""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from typing import Any


class GraphifyConfidence(StrEnum):
    EXTRACTED = "EXTRACTED"
    INFERRED = "INFERRED"
    AMBIGUOUS = "AMBIGUOUS"


@dataclass(frozen=True, slots=True)
class GraphifyNode:
    id: str
    label: str
    source_file: str | None = None
    source_location: str | None = None
    community: int | None = None
    metadata: dict[str, Any] | None = None


@dataclass(frozen=True, slots=True)
class GraphifyLink:
    source: str
    target: str
    relation: str
    confidence: GraphifyConfidence
    confidence_score: float
    source_file: str | None = None
    source_location: str | None = None
    metadata: dict[str, Any] | None = None


@dataclass(frozen=True, slots=True)
class GraphifyGraph:
    nodes: dict[str, GraphifyNode]
    links: tuple[GraphifyLink, ...]
    hyperedges: tuple[dict[str, Any], ...]


@dataclass(frozen=True, slots=True)
class GraphifyRelationPolicy:
    active_inferred_threshold: float = 0.85
    review_inferred_threshold: float = 0.65
    allow_ambiguous_audit: bool = True


@dataclass(frozen=True, slots=True)
class TenderGraphifyRelation:
    source_id: str
    target_id: str
    source_label: str
    target_label: str
    relation_type: str
    confidence: GraphifyConfidence
    confidence_score: float
    review_state: str
    active_for_retrieval: bool
    source_file: str | None
    source_location: str | None
    metadata: dict[str, Any]


RELATION_TYPE_MAPPING = {
    "contains": "MENTIONS",
    "references": "MENTIONS",
    "mentions": "MENTIONS",
    "relates": "RELATED_TO",
    "related_to": "RELATED_TO",
    "conceptually_related_to": "RELATED_TO",
    "semantically_similar_to": "SEMANTICALLY_ALIGNED_WITH",
    "depends": "DEPENDS_ON",
    "depends_on": "DEPENDS_ON",
    "impacts": "IMPACTS",
    "supports": "SUPPORTS",
    "requires": "REQUIRES",
    "implements": "SATISFIES",
    "conflicts_with": "CONFLICTS_WITH",
}


def _as_text(value: Any) -> str:
    return " ".join(str(value or "").split())


def _as_int(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _as_float(value: Any, default: float) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _as_confidence(value: Any) -> GraphifyConfidence:
    text = str(value or GraphifyConfidence.INFERRED.value).upper()
    if text in GraphifyConfidence._value2member_map_:
        return GraphifyConfidence(text)
    return GraphifyConfidence.INFERRED


def load_graphify_graph(path: str | Path) -> GraphifyGraph:
    payload = json.loads(Path(path).read_text(encoding="utf-8"))
    raw_nodes = payload.get("nodes") or []
    raw_links = payload.get("links") or payload.get("edges") or []

    nodes: dict[str, GraphifyNode] = {}
    for item in raw_nodes:
        if not isinstance(item, Mapping):
            continue
        node_id = _as_text(item.get("id"))
        if not node_id:
            continue
        nodes[node_id] = GraphifyNode(
            id=node_id,
            label=_as_text(item.get("label") or node_id),
            source_file=_as_text(item.get("source_file")) or None,
            source_location=_as_text(item.get("source_location")) or None,
            community=_as_int(item.get("community")),
            metadata=dict(item),
        )

    links: list[GraphifyLink] = []
    for item in raw_links:
        if not isinstance(item, Mapping):
            continue
        source = _as_text(item.get("source"))
        target = _as_text(item.get("target"))
        if not source or not target:
            continue
        confidence = _as_confidence(item.get("confidence"))
        default_score = 1.0 if confidence == GraphifyConfidence.EXTRACTED else 0.75
        links.append(
            GraphifyLink(
                source=source,
                target=target,
                relation=_as_text(item.get("relation") or "relates"),
                confidence=confidence,
                confidence_score=_as_float(item.get("confidence_score"), default_score),
                source_file=_as_text(item.get("source_file")) or None,
                source_location=_as_text(item.get("source_location")) or None,
                metadata=dict(item),
            )
        )

    raw_hyperedges = payload.get("hyperedges") or []
    hyperedges = tuple(item for item in raw_hyperedges if isinstance(item, dict))
    return GraphifyGraph(nodes=nodes, links=tuple(links), hyperedges=hyperedges)


def _review_state(link: GraphifyLink, policy: GraphifyRelationPolicy) -> tuple[str, bool]:
    if link.confidence == GraphifyConfidence.EXTRACTED:
        return "active", True
    if link.confidence == GraphifyConfidence.INFERRED:
        if link.confidence_score >= policy.active_inferred_threshold:
            return "active", True
        if link.confidence_score >= policy.review_inferred_threshold:
            return "review", False
        return "audit_only", False
    if policy.allow_ambiguous_audit:
        return "audit_only", False
    return "discard", False


def _relation_provenance(
    link: GraphifyLink,
    source: GraphifyNode,
    target: GraphifyNode,
) -> tuple[str | None, str | None]:
    return (
        link.source_file or source.source_file or target.source_file,
        link.source_location or source.source_location or target.source_location,
    )


def map_graphify_link(
    link: GraphifyLink,
    nodes: Mapping[str, GraphifyNode],
    policy: GraphifyRelationPolicy,
) -> TenderGraphifyRelation | None:
    source = nodes.get(link.source)
    target = nodes.get(link.target)
    if source is None or target is None or source.id == target.id:
        return None

    review_state, active_for_retrieval = _review_state(link, policy)
    if review_state == "discard":
        return None

    source_file, source_location = _relation_provenance(link, source, target)
    missing_provenance = not source_file and not source_location
    if active_for_retrieval and missing_provenance:
        review_state = "review"
        active_for_retrieval = False

    relation_type = RELATION_TYPE_MAPPING.get(link.relation.casefold(), "RELATED_TO")
    return TenderGraphifyRelation(
        source_id=source.id,
        target_id=target.id,
        source_label=source.label,
        target_label=target.label,
        relation_type=relation_type,
        confidence=link.confidence,
        confidence_score=link.confidence_score,
        review_state=review_state,
        active_for_retrieval=active_for_retrieval,
        source_file=source_file,
        source_location=source_location,
        metadata={
            "graphify_source": link.metadata or {},
            "source_node": source.metadata or {},
            "target_node": target.metadata or {},
            "missing_provenance": missing_provenance,
        },
    )
