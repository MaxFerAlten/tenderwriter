"""Offline Graphify enrichment payloads for TenderWriter."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from app.rag.graphify_adapter import (
    GraphifyRelationPolicy,
    TenderGraphifyRelation,
    load_graphify_graph,
    map_graphify_link,
)


@dataclass(frozen=True, slots=True)
class GraphifyEnrichmentPayload:
    tender_id: int | None
    document_id: int | None
    source_document_ref: str | None
    relations: tuple[TenderGraphifyRelation, ...]

    async def import_into(self, graph) -> int:
        imported = 0
        for relation in self.relations:
            await graph.upsert_graphify_relation(
                {
                    "tender_id": self.tender_id,
                    "document_id": self.document_id,
                    "source_document_ref": self.source_document_ref,
                    "source_id": relation.source_id,
                    "target_id": relation.target_id,
                    "source_label": relation.source_label,
                    "target_label": relation.target_label,
                    "relation_type": relation.relation_type,
                    "confidence": relation.confidence.value,
                    "confidence_score": relation.confidence_score,
                    "review_state": relation.review_state,
                    "active_for_retrieval": relation.active_for_retrieval,
                    "source_file": relation.source_file,
                    "source_location": relation.source_location,
                    "metadata": relation.metadata,
                }
            )
            imported += 1
        return imported


def build_graphify_enrichment_payload(
    graph_path: str | Path,
    *,
    tender_id: int | None = None,
    document_id: int | None = None,
    source_document_ref: str | None = None,
    policy: GraphifyRelationPolicy | None = None,
) -> GraphifyEnrichmentPayload:
    graph = load_graphify_graph(graph_path)
    relation_policy = policy or GraphifyRelationPolicy()
    relations: list[TenderGraphifyRelation] = []
    for link in graph.links:
        relation = map_graphify_link(link, graph.nodes, relation_policy)
        if relation is None or relation.review_state == "audit_only":
            continue

        relations.append(
            TenderGraphifyRelation(
                source_id=relation.source_id,
                target_id=relation.target_id,
                source_label=relation.source_label,
                target_label=relation.target_label,
                relation_type=relation.relation_type,
                confidence=relation.confidence,
                confidence_score=relation.confidence_score,
                review_state=relation.review_state,
                active_for_retrieval=relation.active_for_retrieval,
                source_file=relation.source_file,
                source_location=relation.source_location,
                metadata={
                    **relation.metadata,
                    "tender_id": tender_id,
                    "document_id": document_id,
                    "source_document_ref": source_document_ref,
                },
            )
        )

    return GraphifyEnrichmentPayload(
        tender_id=tender_id,
        document_id=document_id,
        source_document_ref=source_document_ref,
        relations=tuple(relations),
    )
