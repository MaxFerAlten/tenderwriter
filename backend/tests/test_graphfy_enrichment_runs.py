from app.models import (
    Document,
    GraphfyEnrichmentRun,
    GraphfyEnrichmentStatus,
    Tender,
)


def test_graphfy_enrichment_status_values_are_stable() -> None:
    assert [status.value for status in GraphfyEnrichmentStatus] == [
        "queued",
        "preparing_corpus",
        "running_graphfy",
        "uploading_minio",
        "importing_neo4j",
        "completed",
        "failed",
        "cancelled",
    ]


def test_graphfy_enrichment_run_model_links_document_and_tender() -> None:
    assert GraphfyEnrichmentRun.__tablename__ == "graphfy_enrichment_runs"
    assert Document.graphfy_enrichment_runs.property.mapper.class_ is GraphfyEnrichmentRun
    assert Tender.graphfy_enrichment_runs.property.mapper.class_ is GraphfyEnrichmentRun

    columns = GraphfyEnrichmentRun.__table__.columns
    assert columns["document_id"].nullable is False
    assert columns["tender_id"].nullable is False
    assert columns["status"].default.arg == GraphfyEnrichmentStatus.QUEUED
    assert columns["progress"].default.arg == 0.0
    assert columns["relations_imported"].default.arg == 0
