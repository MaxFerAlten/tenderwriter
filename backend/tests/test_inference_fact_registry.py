from app.rag.inference_accumulator import AccumulatedEvidence, EvidenceSource
from app.rag.inference_fact_registry import InferenceFactRegistry


def test_fact_registry_extracts_amounts_cig_and_duration() -> None:
    registry = InferenceFactRegistry()
    evidence = AccumulatedEvidence(
        evidence_id="ev-1",
        source=EvidenceSource.SPARSE,
        text="CIG A1B2C3D4E5. Importo euro 10.500,00. Durata 36 mesi.",
        score=0.9,
    )

    facts = registry.extract_candidates(evidence)
    keys = {fact.fact_key.split(":", 1)[0] for fact in facts}

    assert {"cig", "amount", "duration"} <= keys
    assert any(fact.normalized_value == "10500.00" for fact in facts)

