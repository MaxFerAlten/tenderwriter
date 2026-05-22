"""Prompt-facing builder must hide coverage / missing trace and confidence scores."""

from __future__ import annotations

from app.rag.inference_accumulator import (
    AccumulatedEvidence,
    AccumulatedRelation,
    EvidenceSource,
    TenderInferenceAccumulator,
)
from app.rag.inference_context_builder import InferenceContextBuilder


def _acc_with_relation(confidence: float) -> TenderInferenceAccumulator:
    acc = TenderInferenceAccumulator(tender_id=1, user_query="q")
    acc.register_facet("requirements", "Requisiti", required=True, query_variants=["req"])
    acc.add_evidence(
        "requirements",
        AccumulatedEvidence(
            evidence_id="e1",
            source=EvidenceSource.SPARSE,
            text="SLA 99,5%",
            score=0.6,
            metadata={"facet_key": "requirements"},
        ),
    )
    acc.add_relation(
        "requirements",
        AccumulatedRelation(
            relation_id="r1",
            source_node="SLA",
            target_node="Penalties",
            relation_type="IMPACTS",
            confidence=confidence,
            evidence_ids=["e1"],
            path=["SLA", "Penalties"],
        ),
    )
    return acc


def test_build_for_prompt_omits_coverage_and_missing_and_sources() -> None:
    acc = _acc_with_relation(confidence=0.95)
    text = InferenceContextBuilder().build_for_prompt(acc)
    assert "COVERAGE_START" not in text
    assert "MISSING_COVERAGE_START" not in text
    assert "SOURCE_START" not in text


def test_build_for_prompt_includes_high_confidence_graph_paths_without_scores() -> None:
    acc = _acc_with_relation(confidence=0.95)
    text = InferenceContextBuilder().build_for_prompt(acc)
    assert "GRAPH_PATHS_START" in text
    assert "SLA --IMPACTS--> Penalties" in text
    assert "confidence=" not in text


def test_build_for_prompt_omits_low_confidence_graph_paths() -> None:
    acc = _acc_with_relation(confidence=0.70)
    text = InferenceContextBuilder().build_for_prompt(acc)
    assert "GRAPH_PATHS_START" not in text


def test_build_for_trace_keeps_all_blocks() -> None:
    acc = _acc_with_relation(confidence=0.70)
    text = InferenceContextBuilder().build_for_trace(acc)
    assert "COVERAGE_START" in text
    assert "SOURCE_START" in text
    assert "GRAPH_PATHS_START" in text
