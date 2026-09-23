from app.rag.fact_registry import TenderFactRegistry, extract_facts_from_evidence
from app.rag.inference_accumulator import (
    AccumulatedEvidence,
    EvidenceSource,
    FacetStatus,
    TenderInferenceAccumulator,
)


def _evidence(evidence_id: str, text: str) -> AccumulatedEvidence:
    return AccumulatedEvidence(
        evidence_id=evidence_id,
        source=EvidenceSource.SPARSE,
        text=text,
        score=0.87,
        tender_id=42,
        document_id=7,
        page_number=3,
        source_document_ref="disciplinare.pdf",
    )


def test_extracts_numeric_and_identifier_facts_by_facet() -> None:
    text = (
        "Procedura 12345/2026 con CIG Z2F3A1B2C3. "
        "Importo a base d'asta € 150.000,00, durata 36 mesi, "
        "scadenza 15/06/2026 e ribasso massimo 10%."
    )

    cig_facts = extract_facts_from_evidence("cig_lots", _evidence("ev-cigs", text))
    amount_facts = extract_facts_from_evidence("amounts", _evidence("ev-amounts", text))
    duration_facts = extract_facts_from_evidence("duration", _evidence("ev-duration", text))
    deadline_facts = extract_facts_from_evidence("deadlines", _evidence("ev-deadline", text))

    assert [(fact.fact_key, fact.normalized_value) for fact in cig_facts] == [
        ("cig_lots:cig", "Z2F3A1B2C3"),
        ("cig_lots:procedure_id", "12345/2026"),
    ]
    assert [(fact.fact_key, fact.normalized_value) for fact in amount_facts] == [
        ("amounts:amount", "150000.00"),
        ("amounts:percentage", "10%"),
    ]
    assert [(fact.fact_key, fact.normalized_value) for fact in duration_facts] == [
        ("duration:duration", "36 mesi"),
    ]
    assert [(fact.fact_key, fact.normalized_value) for fact in deadline_facts] == [
        ("deadlines:date", "2026-06-15"),
        ("deadlines:duration", "36 mesi"),
    ]


def test_fact_registry_adds_extracted_facts_to_accumulator() -> None:
    accumulator = TenderInferenceAccumulator(tender_id=42, user_query="importo e cig")
    accumulator.register_facet(
        "amounts",
        "Importi",
        required=True,
        query_variants=["importo base asta"],
    )
    evidence = _evidence("ev-1", "Importo complessivo pari a € 150.000,00.")

    TenderFactRegistry().add_evidence_facts(accumulator, "amounts", evidence)

    assert accumulator.facets["amounts"].status == FacetStatus.COVERED
    assert accumulator.facts["amounts:amount"].value == "€ 150.000,00"
    assert accumulator.facts["amounts:amount"].normalized_value == "150000.00"
    assert accumulator.facts["amounts:amount"].evidence_ids == ["ev-1"]
    assert accumulator.facts["amounts:amount"].is_numeric_or_identifier is True


def test_fact_registry_marks_conflicting_numeric_values() -> None:
    accumulator = TenderInferenceAccumulator(tender_id=42, user_query="importo gara")
    accumulator.register_facet(
        "amounts",
        "Importi",
        required=True,
        query_variants=["importo base asta"],
    )
    registry = TenderFactRegistry()

    registry.add_evidence_facts(
        accumulator,
        "amounts",
        _evidence("ev-1", "Importo complessivo pari a € 150.000,00."),
    )
    registry.add_evidence_facts(
        accumulator,
        "amounts",
        _evidence("ev-2", "Importo complessivo pari a € 175.000,00."),
    )

    assert accumulator.facets["amounts"].status == FacetStatus.CONFLICT
    assert accumulator.contradictions == [
        {
            "fact_key": "amounts:amount",
            "facet_key": "amounts",
            "old_value": "€ 150.000,00",
            "new_value": "€ 175.000,00",
            "evidence_ids": ["ev-1", "ev-2"],
        }
    ]


def test_fact_registry_deduplicates_same_fact_in_single_evidence() -> None:
    evidence = _evidence("ev-1", "CIG Z2F3A1B2C3 richiamato; CIG: Z2F3A1B2C3 confermato.")

    facts = extract_facts_from_evidence("cig_lots", evidence)

    assert [(fact.fact_key, fact.normalized_value, fact.evidence_ids) for fact in facts] == [
        ("cig_lots:cig", "Z2F3A1B2C3", ["ev-1"]),
    ]


def test_cig_derivato_is_not_extracted_as_cig_fact() -> None:
    # bug/002.md root cause B1: "CIG derivato" boilerplate must not yield a
    # phantom CIG fact; only real alphanumeric codes (with digits) qualify.
    text = (
        "Per ogni contratto attuativo dovrà essere richiesto il CIG derivato. "
        "L'accordo quadro ha CIG Z2F3A1B2C3."
    )

    cig_facts = extract_facts_from_evidence("cig_lots", _evidence("ev-derivato", text))

    assert [(fact.fact_key, fact.normalized_value) for fact in cig_facts] == [
        ("cig_lots:cig", "Z2F3A1B2C3"),
    ]
