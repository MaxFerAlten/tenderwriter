from app.rag.inference_accumulator import TenderInferenceAccumulator
from app.rag.inference_facets import (
    build_inference_facet_definitions,
    plan_inference_facets,
    register_facets_on_accumulator,
)
from app.rag.planningcoverage import PLANNING_COVERAGE_SLOTS


def test_facet_definitions_mirror_planning_coverage_slots() -> None:
    definitions = build_inference_facet_definitions()

    assert list(definitions) == list(PLANNING_COVERAGE_SLOTS)
    for key, slot in PLANNING_COVERAGE_SLOTS.items():
        facet = definitions[key]
        assert facet.key == slot.key
        assert facet.label == slot.label
        assert facet.trigger_terms == slot.trigger_terms
        assert facet.query_variants == slot.queries
        assert facet.evidence_terms == slot.evidence_terms


def test_broad_tender_query_plans_all_required_facets() -> None:
    facets = plan_inference_facets("riassumi gli elementi principali della gara", broad=True)

    assert [facet.key for facet in facets] == list(PLANNING_COVERAGE_SLOTS)
    assert all(facet.required_for_broad_tender_query for facet in facets)


def test_specific_certification_query_prefers_graph_retrieval() -> None:
    facets = plan_inference_facets("Quali certificazioni ISO sono richieste?")

    assert [facet.key for facet in facets] == ["certifications"]
    assert facets[0].preferred_retrievers[0] == "graph"


def test_numeric_identifier_query_prefers_sparse_retrieval() -> None:
    facets = plan_inference_facets("importo base d'asta e CIG")

    assert [facet.key for facet in facets] == ["cig_lots", "amounts"]
    assert all(facet.preferred_retrievers[0] == "sparse" for facet in facets)


def test_register_facets_on_accumulator() -> None:
    accumulator = TenderInferenceAccumulator(tender_id=42, user_query="importo base d'asta e CIG")
    facets = plan_inference_facets("importo base d'asta e CIG")

    register_facets_on_accumulator(accumulator, facets)

    assert list(accumulator.facets) == ["cig_lots", "amounts"]
    assert accumulator.facets["amounts"].label == PLANNING_COVERAGE_SLOTS["amounts"].label
    assert accumulator.facets["amounts"].required is True
    assert accumulator.facets["amounts"].query_variants == list(
        PLANNING_COVERAGE_SLOTS["amounts"].queries
    )
