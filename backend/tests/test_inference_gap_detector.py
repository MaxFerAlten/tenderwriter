from app.rag.inference_accumulator import (
    AccumulatedEvidence,
    EvidenceSource,
    FacetStatus,
    TenderInferenceAccumulator,
)
from app.rag.inference_facets import plan_inference_facets, register_facets_on_accumulator
from app.rag.inference_gap_detector import (
    build_second_pass_plan,
    mark_residual_gaps,
    record_gap_retrieval_steps,
)


def _broad_accumulator() -> TenderInferenceAccumulator:
    accumulator = TenderInferenceAccumulator(
        tender_id=42,
        user_query="descrivimi dettagliatamente ogni aspetto della gara",
    )
    register_facets_on_accumulator(
        accumulator,
        plan_inference_facets(accumulator.user_query, broad=True),
    )
    return accumulator


def test_second_pass_activates_when_coverage_is_below_threshold() -> None:
    accumulator = _broad_accumulator()
    accumulator.add_evidence(
        "amounts",
        AccumulatedEvidence(
            evidence_id="ev-amount",
            source=EvidenceSource.SPARSE,
            text="Importo base d'asta € 150.000,00.",
            score=0.9,
        ),
    )

    plan = build_second_pass_plan(accumulator, min_coverage=0.85)

    assert plan.activated is True
    assert plan.coverage_score < 0.85
    assert len(plan.gaps) > 1
    assert sum(len(gap.generated_queries) for gap in plan.gaps) > 1


def test_partial_facet_with_too_little_evidence_is_a_gap() -> None:
    accumulator = _broad_accumulator()
    accumulator.add_evidence(
        "documents",
        AccumulatedEvidence(
            evidence_id="ev-doc",
            source=EvidenceSource.GRAPH,
            text="Documento richiesto: disciplinare di gara.",
            score=0.8,
        ),
    )

    plan = build_second_pass_plan(
        accumulator,
        min_coverage=0.0,
        min_evidence_by_facet={"documents": 2},
    )

    documents_gap = next(gap for gap in plan.gaps if gap.facet_key == "documents")
    assert documents_gap.reason == "insufficient_evidence"
    assert documents_gap.evidence_count == 1
    assert documents_gap.required_evidence_count == 2


def test_graph_retrieval_is_forced_for_relational_facets() -> None:
    accumulator = TenderInferenceAccumulator(tender_id=42, user_query="certificazioni ISO")
    register_facets_on_accumulator(
        accumulator,
        plan_inference_facets(accumulator.user_query),
    )

    plan = build_second_pass_plan(accumulator, min_coverage=0.85)

    assert [gap.facet_key for gap in plan.gaps] == ["certifications"]
    assert plan.gaps[0].preferred_retrievers[0] == "graph"
    assert any("certificazione" in query.casefold() for query in plan.gaps[0].generated_queries)


def test_gap_retrieval_trace_and_residual_marking() -> None:
    accumulator = TenderInferenceAccumulator(tender_id=42, user_query="certificazioni ISO")
    register_facets_on_accumulator(
        accumulator,
        plan_inference_facets(accumulator.user_query),
    )
    plan = build_second_pass_plan(accumulator, min_coverage=0.85)

    record_gap_retrieval_steps(accumulator, plan)
    mark_residual_gaps(accumulator, plan.gaps, reason="Second pass senza evidenze.")

    assert accumulator.steps[0].action == "gap_retrieval"
    assert accumulator.steps[0].facet_key == "certifications"
    assert accumulator.steps[0].retriever == "graph"
    assert accumulator.facets["certifications"].status == FacetStatus.MISSING
    assert accumulator.facets["certifications"].missing_reason == "Second pass senza evidenze."
