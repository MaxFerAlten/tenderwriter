from app.rag.inference_accumulator import (
    AccumulatedEvidence,
    AccumulatedRelation,
    EvidenceSource,
    TenderInferenceAccumulator,
)
from app.rag.inference_context_builder import InferenceContextBuilder


def test_context_builder_emits_coverage_sources_and_graph_paths() -> None:
    acc = TenderInferenceAccumulator(tender_id=42, user_query="descrivi la gara")
    acc.register_facet("sla_penalties", "SLA e penali", required=True, query_variants=[])
    acc.add_evidence(
        "sla_penalties",
        AccumulatedEvidence(
            evidence_id="ev-1",
            source=EvidenceSource.GRAPH,
            text="SLA disponibilita con penali.",
            score=0.91,
            page_number=36,
            metadata={"facet_key": "sla_penalties"},
        ),
    )
    acc.add_relation(
        "sla_penalties",
        AccumulatedRelation(
            relation_id="rel-1",
            source_node="SLA",
            target_node="Penali",
            relation_type="IMPACTS",
            confidence=0.91,
            evidence_ids=["ev-1"],
            path=["SLA", "Penali"],
        ),
    )

    context = InferenceContextBuilder().build(acc)

    assert "COVERAGE_START" in context
    assert "SOURCE_START id=ev-1 facet=sla_penalties source=graph" in context
    assert "GRAPH_PATHS_START" in context
    assert "SLA --IMPACTS--> Penali" in context
