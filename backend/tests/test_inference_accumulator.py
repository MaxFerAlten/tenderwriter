from app.rag.inference_accumulator import (
    AccumulatedEvidence,
    AccumulatedFact,
    EvidenceSource,
    FacetStatus,
    TenderInferenceAccumulator,
)


def test_accumulator_tracks_coverage_and_missing_facets() -> None:
    acc = TenderInferenceAccumulator(tender_id=42, user_query="descrivi la gara")
    acc.register_facet("identification", "Identificazione", required=True, query_variants=[])
    acc.register_facet("sla_penalties", "SLA e penali", required=True, query_variants=[])

    acc.add_evidence(
        "identification",
        AccumulatedEvidence(
            evidence_id="ev-1",
            source=EvidenceSource.SPARSE,
            text="Procedura aperta del Comune.",
            score=0.8,
        ),
    )

    acc.mark_missing("sla_penalties", "Nessuna evidenza SLA trovata.")

    assert acc.coverage_score() == 0.5
    assert acc.facets["identification"].status == FacetStatus.PARTIAL
    assert acc.missing_required_facets()[0].key == "sla_penalties"


def test_accumulator_detects_conflicting_numeric_fact() -> None:
    acc = TenderInferenceAccumulator(tender_id=42, user_query="importi")
    acc.register_facet("amounts", "Importi", required=True, query_variants=[])

    acc.add_fact(
        AccumulatedFact(
            fact_key="amount:base_asta",
            facet_key="amounts",
            value="euro 10.000,00",
            normalized_value="10000.00",
            confidence=0.9,
            evidence_ids=["ev-1"],
            is_numeric_or_identifier=True,
        )
    )
    acc.add_fact(
        AccumulatedFact(
            fact_key="amount:base_asta",
            facet_key="amounts",
            value="euro 12.000,00",
            normalized_value="12000.00",
            confidence=0.9,
            evidence_ids=["ev-2"],
            is_numeric_or_identifier=True,
        )
    )

    assert acc.facets["amounts"].status == FacetStatus.CONFLICT
    assert len(acc.contradictions) == 1
