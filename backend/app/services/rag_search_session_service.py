"""Persistence for inference accumulator search traces."""

from __future__ import annotations

import hashlib

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import (
    RAGSearchEvidence,
    RAGSearchFacetState,
    RAGSearchFact,
    RAGSearchInferenceStep,
    RAGSearchRelation,
    RAGSearchSession,
)
from app.rag.inference_accumulator import TenderInferenceAccumulator


class RAGSearchSessionService:
    async def persist(
        self,
        db: AsyncSession,
        accumulator: TenderInferenceAccumulator,
        *,
        user_id: int | None,
        status: str = "completed",
    ) -> int:
        session = RAGSearchSession(
            tender_id=accumulator.tender_id,
            user_id=user_id,
            query=accumulator.user_query,
            language=accumulator.language,
            coverage_score=accumulator.coverage_score(),
            status=status,
            metadata_json={"contradictions": accumulator.contradictions},
        )
        db.add(session)
        await db.flush()

        for facet in accumulator.facets.values():
            db.add(
                RAGSearchFacetState(
                    session_id=session.id,
                    facet_key=facet.key,
                    facet_label=facet.label,
                    required=facet.required,
                    status=facet.status.value,
                    confidence=facet.confidence,
                    evidence_count=len(facet.evidence_ids),
                    fact_count=len(facet.fact_keys),
                    relation_count=len(facet.relation_ids),
                    missing_reason=facet.missing_reason,
                    metadata_json={},
                )
            )

        for evidence in accumulator.evidence.values():
            db.add(
                RAGSearchEvidence(
                    session_id=session.id,
                    facet_key=str(evidence.metadata.get("facet_key") or ""),
                    evidence_uid=evidence.evidence_id,
                    source=evidence.source.value,
                    text=evidence.text,
                    text_hash=hashlib.sha256(evidence.text.encode()).hexdigest(),
                    score=evidence.score,
                    document_id=evidence.document_id,
                    chunk_index=evidence.chunk_index,
                    page_number=evidence.page_number,
                    source_document_ref=evidence.source_document_ref,
                    section_title=evidence.section_title,
                    ontology_domain=evidence.ontology_domain,
                    metadata_json=evidence.metadata,
                )
            )

        for fact in accumulator.facts.values():
            db.add(
                RAGSearchFact(
                    session_id=session.id,
                    facet_key=fact.facet_key,
                    fact_key=fact.fact_key,
                    value=fact.value,
                    normalized_value=fact.normalized_value,
                    confidence=fact.confidence,
                    is_numeric_or_identifier=fact.is_numeric_or_identifier,
                    evidence_uids=fact.evidence_ids,
                    metadata_json=fact.metadata,
                )
            )

        for relation in accumulator.relations.values():
            db.add(
                RAGSearchRelation(
                    session_id=session.id,
                    facet_key=str(relation.metadata.get("facet_key") or ""),
                    relation_uid=relation.relation_id,
                    source_node=relation.source_node,
                    target_node=relation.target_node,
                    relation_type=relation.relation_type,
                    confidence=relation.confidence,
                    path=relation.path,
                    evidence_uids=relation.evidence_ids,
                    metadata_json=relation.metadata,
                )
            )

        for step in accumulator.steps:
            db.add(
                RAGSearchInferenceStep(
                    session_id=session.id,
                    step_index=step.index,
                    action=step.action,
                    facet_key=step.facet_key,
                    query=step.query,
                    retriever=step.retriever,
                    metadata_json=step.notes,
                )
            )

        return int(session.id)
