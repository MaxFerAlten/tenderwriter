from app.rag.inference_accumulator import (
    AccumulatedEvidence,
    AccumulatedFact,
    AccumulatedRelation,
    EvidenceSource,
    FacetStatus,
    TenderInferenceAccumulator,
)
from app.rag.inference_context_builder import build_inference_context


def _accumulator() -> TenderInferenceAccumulator:
    accumulator = TenderInferenceAccumulator(
        tender_id=42,
        user_query="descrivi gara",
    )
    accumulator.register_facet("amounts", "Importi", True, ["importo base asta"])
    accumulator.register_facet("documents", "Documenti", True, ["documenti richiesti"])
    accumulator.register_facet("sla_penalties", "SLA e penali", True, ["SLA penali"])
    return accumulator


def test_context_builder_emits_ordered_auditable_blocks() -> None:
    accumulator = _accumulator()
    accumulator.add_evidence(
        "amounts",
        AccumulatedEvidence(
            evidence_id="ev-amount",
            source=EvidenceSource.SPARSE,
            text="Importo complessivo pari a € 150.000,00.",
            score=0.91,
            page_number=3,
            source_document_ref="disciplinare.pdf",
        ),
    )
    accumulator.add_fact(
        AccumulatedFact(
            fact_key="amounts:amount",
            facet_key="amounts",
            value="€ 150.000,00",
            normalized_value="150000.00",
            confidence=0.91,
            evidence_ids=["ev-amount"],
            is_numeric_or_identifier=True,
        )
    )
    accumulator.mark_missing("documents", "Nessun documento richiesto trovato.")

    context = build_inference_context(accumulator)

    markers = [
        "FACT_SHEET_START",
        "FACT_SHEET_END",
        "COVERAGE_START",
        "COVERAGE_END",
        "SOURCE_START",
        "SOURCE_END",
        "GRAPH_PATHS_START",
        "GRAPH_PATHS_END",
        "MISSING_START",
        "MISSING_END",
    ]
    positions = [context.index(marker) for marker in markers]
    assert positions == sorted(positions)
    assert "amounts:amount = € 150.000,00 [evidence: ev-amount]" in context
    assert "coverage_score:" in context
    assert "documents: missing - Nessun documento richiesto trovato." in context


def test_context_builder_orders_sources_by_facet_then_score() -> None:
    accumulator = _accumulator()
    accumulator.add_evidence(
        "amounts",
        AccumulatedEvidence(
            evidence_id="ev-low",
            source=EvidenceSource.DENSE,
            text="Importo ipotetico non prioritario.",
            score=0.3,
        ),
    )
    accumulator.add_evidence(
        "amounts",
        AccumulatedEvidence(
            evidence_id="ev-high",
            source=EvidenceSource.SPARSE,
            text="Importo a base d'asta pari a € 150.000,00.",
            score=0.95,
        ),
    )

    context = build_inference_context(accumulator)

    assert context.index("SOURCE_START id=ev-high") < context.index("SOURCE_START id=ev-low")


def test_context_builder_renders_graph_paths_with_provenance() -> None:
    accumulator = _accumulator()
    accumulator.add_evidence(
        "sla_penalties",
        AccumulatedEvidence(
            evidence_id="ev-graph",
            source=EvidenceSource.GRAPH,
            text="SLA collegati a penali per mancato rispetto.",
            score=0.86,
        ),
    )
    accumulator.add_relation(
        "sla_penalties",
        AccumulatedRelation(
            relation_id="rel-1",
            source_node="SLA",
            target_node="Penali",
            relation_type="IMPACTS",
            confidence=0.86,
            evidence_ids=["ev-graph"],
            path=["SLA", "IMPACTS", "Penali"],
        ),
    )

    context = build_inference_context(accumulator)

    assert "GRAPH_PATHS_START" in context
    assert "sla_penalties: SLA -> IMPACTS -> Penali" in context
    assert "[evidence: ev-graph confidence: 0.86]" in context


def test_context_builder_marks_pending_required_facets_as_missing_context() -> None:
    accumulator = _accumulator()

    context = build_inference_context(accumulator)

    assert accumulator.facets["amounts"].status == FacetStatus.PENDING
    assert "amounts: pending - gap not resolved" in context
    assert "documents: pending - gap not resolved" in context
