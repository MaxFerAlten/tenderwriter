from app.services.rag_generation_quality import (
    evaluate_generation_quality,
    retrieved_corpus_from_sources,
)


def test_quality_report_detects_placeholder_value_collision() -> None:
    report = evaluate_generation_quality(
        "Il CIG non verificato e' CIG B33988ECF0.",
        evidence_corpus="CIG B33988ECF0",
    )

    assert not report.passed
    assert report.placeholder_value_collisions == ("cig",)


def test_quality_report_detects_unsupported_sensitive_claim() -> None:
    report = evaluate_generation_quality(
        "Serve Qualificazione ACN e PaaS Fully Managed.",
        evidence_corpus="La gara riguarda CI/CD e vulnerability assessment.",
    )

    assert not report.passed
    assert report.unsupported_sensitive_claims == ("ACN", "PaaS", "Fully Managed")


def test_quality_report_detects_unqualified_duration_conflict() -> None:
    report = evaluate_generation_quality(
        "La durata e' 60 mesi. La durata e' anche 12 mesi.",
        evidence_corpus="durata 60 mesi fase transitoria 12 mesi",
    )

    assert not report.passed
    assert report.duration_coherence["passed"] is False


def test_quality_report_passes_grounded_answer() -> None:
    report = evaluate_generation_quality(
        "La gara ha CIG B33988ECF0 e importo EUR 5.999.723,60.",
        evidence_corpus="CIG B33988ECF0 importo EUR 5.999.723,60",
    )

    assert report.passed
    assert report.failures == ()


def test_retrieved_corpus_from_sources_joins_source_text() -> None:
    corpus = retrieved_corpus_from_sources(
        [
            {"text": "CIG B33988ECF0"},
            {"text": "Importo EUR 5.999.723,60"},
            {"metadata": {"ignored": True}},
        ]
    )

    assert corpus == "cig b33988ecf0\nimporto eur 5.999.723,60"
