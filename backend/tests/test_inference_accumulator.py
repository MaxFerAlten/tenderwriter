from app.rag.inference_accumulator import (
    AccumulatedEvidence,
    AccumulatedFact,
    AccumulatedRelation,
    EvidenceSource,
    FacetStatus,
    InferenceStep,
    TenderInferenceAccumulator,
)


def test_accumulator_tracks_evidence_facts_relations_and_coverage() -> None:
    accumulator = TenderInferenceAccumulator(tender_id=42, user_query="descrivi gara")
    accumulator.register_facet(
        key="sla_penalties",
        label="SLA e penali",
        required=True,
        query_variants=["SLA penali livelli servizio"],
    )

    evidence = AccumulatedEvidence(
        evidence_id="chunk-1",
        source=EvidenceSource.GRAPHIFY,
        text="SLA con penali per mancato rispetto dei livelli di servizio.",
        score=0.91,
        tender_id=42,
        page_number=20,
        source_document_ref="capitolato.pdf",
    )
    accumulator.add_evidence("sla_penalties", evidence)

    fact = AccumulatedFact(
        fact_key="penalty:service_level",
        facet_key="sla_penalties",
        value="penali previste per SLA",
        normalized_value="penali_sla",
        confidence=0.91,
        evidence_ids=["chunk-1"],
    )
    accumulator.add_fact(fact)

    relation = AccumulatedRelation(
        relation_id="rel-1",
        source_node="SLA",
        target_node="Penali",
        relation_type="IMPACTS",
        confidence=0.91,
        evidence_ids=["chunk-1"],
        path=["SLA", "IMPACTS", "Penali"],
    )
    accumulator.add_relation("sla_penalties", relation)

    accumulator.add_step(
        InferenceStep(
            index=0,
            action="facet_retrieval",
            facet_key="sla_penalties",
            query="SLA penali livelli servizio",
            retriever="graph",
            produced_evidence_ids=["chunk-1"],
        )
    )

    facet = accumulator.facets["sla_penalties"]
    assert facet.status == FacetStatus.COVERED
    assert facet.evidence_ids == ["chunk-1"]
    assert facet.fact_keys == ["penalty:service_level"]
    assert facet.relation_ids == ["rel-1"]
    assert accumulator.coverage_score() == 1.0
    assert accumulator.missing_required_facets() == []
    assert accumulator.steps[0].action == "facet_retrieval"


def test_accumulator_detects_conflicting_numeric_or_identifier_fact() -> None:
    accumulator = TenderInferenceAccumulator(tender_id=42, user_query="importi gara")
    accumulator.register_facet(
        key="amounts",
        label="Importi",
        required=True,
        query_variants=["importo base asta"],
    )

    accumulator.add_fact(
        AccumulatedFact(
            fact_key="amount:base_asta",
            facet_key="amounts",
            value="€ 10.000.000",
            normalized_value="10000000",
            confidence=0.9,
            evidence_ids=["ev1"],
            is_numeric_or_identifier=True,
        )
    )
    accumulator.add_fact(
        AccumulatedFact(
            fact_key="amount:base_asta",
            facet_key="amounts",
            value="€ 12.000.000",
            normalized_value="12000000",
            confidence=0.9,
            evidence_ids=["ev2"],
            is_numeric_or_identifier=True,
        )
    )

    assert accumulator.facets["amounts"].status == FacetStatus.CONFLICT
    assert len(accumulator.contradictions) == 1
    assert accumulator.contradictions[0]["fact_key"] == "amount:base_asta"
    assert accumulator.is_ready_for_generation() is False


def test_accumulator_reports_missing_required_facets() -> None:
    accumulator = TenderInferenceAccumulator(tender_id=42, user_query="descrivi gara")
    accumulator.register_facet(
        key="identification",
        label="Identificazione",
        required=True,
        query_variants=["procedura stazione appaltante"],
    )
    accumulator.register_facet(
        key="platform",
        label="Piattaforma",
        required=False,
        query_variants=["piattaforma telematica"],
    )
    accumulator.mark_missing("identification", "Nessuna evidenza trovata.")

    missing = accumulator.missing_required_facets()

    assert [facet.key for facet in missing] == ["identification"]
    assert accumulator.coverage_score() == 0.0
    assert accumulator.is_ready_for_generation(min_coverage=0.85) is False
