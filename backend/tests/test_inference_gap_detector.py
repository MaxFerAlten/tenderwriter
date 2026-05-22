from app.rag.inference_accumulator import (
    AccumulatedEvidence,
    EvidenceSource,
    TenderInferenceAccumulator,
)
from app.rag.inference_gap_detector import InferenceGapDetector


def test_gap_detector_requires_more_evidence_for_complex_facets() -> None:
    acc = TenderInferenceAccumulator(tender_id=42, user_query="descrivi ogni aspetto")
    acc.register_facet("sla_penalties", "SLA e penali", required=True, query_variants=[])
    acc.add_evidence(
        "sla_penalties",
        AccumulatedEvidence(
            evidence_id="ev-1",
            source=EvidenceSource.GRAPH,
            text="Sono previste penali.",
            score=0.8,
        ),
    )

    gaps = InferenceGapDetector().find_gaps(acc)

    assert [gap.key for gap in gaps] == ["sla_penalties"]

