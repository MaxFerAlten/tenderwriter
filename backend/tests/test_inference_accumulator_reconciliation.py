"""Reconciliation between fact registry, gap detector, and missing-block emission."""

from __future__ import annotations

from app.rag.inference_accumulator import (
    AccumulatedEvidence,
    AccumulatedFact,
    EvidenceSource,
    FacetStatus,
    TenderInferenceAccumulator,
)
from app.rag.inference_context_builder import InferenceContextBuilder


def _new_acc() -> TenderInferenceAccumulator:
    acc = TenderInferenceAccumulator(tender_id=1, user_query="riassumi gara")
    acc.register_facet("cig_lots", "CIG e Lotti", required=True, query_variants=["CIG"])
    acc.register_facet("amounts", "Importi", required=True, query_variants=["importo"])
    return acc


def test_fact_promotion_clears_missing_reason() -> None:
    acc = _new_acc()
    acc.mark_missing("cig_lots", "Nessuna evidenza sufficiente dopo il primo retrieval.")
    assert acc.facets["cig_lots"].status == FacetStatus.MISSING
    assert acc.facets["cig_lots"].missing_reason

    acc.add_fact(
        AccumulatedFact(
            fact_key="cig:abc",
            facet_key="cig_lots",
            value="CIG B33988ECF0",
            normalized_value="B33988ECF0",
            confidence=0.9,
            evidence_ids=["e1"],
            is_numeric_or_identifier=True,
        )
    )
    assert acc.facets["cig_lots"].status == FacetStatus.COVERED
    assert acc.facets["cig_lots"].missing_reason is None


def test_missing_block_omits_facet_with_extracted_fact() -> None:
    acc = _new_acc()
    acc.mark_missing("cig_lots", "Nessuna evidenza sufficiente dopo il primo retrieval.")
    acc.add_fact(
        AccumulatedFact(
            fact_key="cig:abc",
            facet_key="cig_lots",
            value="CIG B33988ECF0",
            normalized_value="B33988ECF0",
            confidence=0.9,
            evidence_ids=["e1"],
            is_numeric_or_identifier=True,
        )
    )
    block = InferenceContextBuilder()._build_missing_block(acc)
    assert "cig_lots" not in block


def test_missing_block_omits_facet_with_numeric_evidence_even_without_fact() -> None:
    acc = _new_acc()
    acc.mark_missing("amounts", "Nessuna evidenza sufficiente dopo il primo retrieval.")
    evidence = AccumulatedEvidence(
        evidence_id="e2",
        source=EvidenceSource.SPARSE,
        text="Importo complessivo € 5.999.723,60",
        score=0.7,
        metadata={"facet_key": "amounts", "is_numeric_or_identifier": True},
    )
    acc.add_evidence("amounts", evidence)
    block = InferenceContextBuilder()._build_missing_block(acc)
    assert "amounts" not in block


def test_missing_block_filter_excludes_facet_with_fact_keys_even_if_status_missing() -> None:
    acc = _new_acc()
    acc.mark_missing("cig_lots", "Nessuna evidenza")
    acc.facts["cig:abc"] = AccumulatedFact(
        fact_key="cig:abc",
        facet_key="cig_lots",
        value="CIG B33988ECF0",
        normalized_value="B33988ECF0",
        confidence=0.9,
        evidence_ids=["e1"],
        is_numeric_or_identifier=True,
    )
    acc.facets["cig_lots"].fact_keys.append("cig:abc")
    assert acc.facets["cig_lots"].status == FacetStatus.MISSING
    block = InferenceContextBuilder()._build_missing_block(acc)
    assert "cig_lots" not in block


def test_missing_block_filter_excludes_facet_with_numeric_evidence_even_if_status_missing() -> None:
    acc = _new_acc()
    acc.mark_missing("amounts", "Nessuna evidenza")
    evidence = AccumulatedEvidence(
        evidence_id="e9",
        source=EvidenceSource.SPARSE,
        text="Importo € 5.999.723,60",
        score=0.7,
        metadata={"facet_key": "amounts", "is_numeric_or_identifier": True},
    )
    acc.evidence["e9"] = evidence
    acc.facets["amounts"].evidence_ids.append("e9")
    assert acc.facets["amounts"].status == FacetStatus.MISSING
    block = InferenceContextBuilder()._build_missing_block(acc)
    assert "amounts" not in block
