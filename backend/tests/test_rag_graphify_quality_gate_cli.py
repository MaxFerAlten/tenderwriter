"""Unit tests for the RAG Graphify quality gate CLI."""

from app.utils.rag_graphify_quality_gate import (
    build_parser,
    build_quality_gate_payload,
)


def test_build_parser_reads_defaults() -> None:
    args = build_parser().parse_args(["--admin-password", "secret", "--tender-id", "42"])

    assert args.backend_url == "http://localhost:8000"
    assert args.tender_id == 42


def test_build_report_combines_retrieval_generation_and_quality() -> None:
    response = {
        "answer": "La gara ha CIG B33988ECF0.",
        "sources": [{"text": "CIG B33988ECF0"}],
        "coverage": {"score": 1.0},
        "trace_id": 9,
    }

    report = build_quality_gate_payload(
        git_sha="abc123",
        backend_url="http://backend",
        tender_id=42,
        query="q",
        retrieval_reports={"dense_sparse": {"recall_at_k": 0.5}, "graph_safe": {"recall_at_k": 0.7}},
        response=response,
    )

    assert report["generation_quality"]["passed"] is True
    assert report["retrieval"]["graph_safe"]["recall_at_k"] == 0.7
    assert report["trace_id"] == 9
