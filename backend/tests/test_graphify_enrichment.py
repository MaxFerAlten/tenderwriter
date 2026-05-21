from pathlib import Path

from app.services.graphify_enrichment import build_graphify_enrichment_payload


def test_build_graphify_enrichment_payload_filters_by_confidence(tmp_path: Path) -> None:
    path = tmp_path / "graph.json"
    path.write_text(
        """
        {
          "nodes": [
            {"id": "a", "label": "SLA", "source_file": "capitolato.md", "source_location": "L10"},
            {"id": "b", "label": "Penali", "source_file": "capitolato.md", "source_location": "L20"},
            {"id": "c", "label": "Rumore", "source_file": "capitolato.md", "source_location": "L30"}
          ],
          "links": [
            {"source": "a", "target": "b", "relation": "impacts", "confidence": "INFERRED", "confidence_score": 0.91},
            {"source": "a", "target": "c", "relation": "relates", "confidence": "INFERRED", "confidence_score": 0.20}
          ]
        }
        """,
        encoding="utf-8",
    )

    payload = build_graphify_enrichment_payload(
        path,
        tender_id=42,
        document_id=7,
        source_document_ref="capitolato.pdf",
    )

    assert payload.tender_id == 42
    assert payload.document_id == 7
    assert len(payload.relations) == 1
    assert payload.relations[0].relation_type == "IMPACTS"
    assert payload.relations[0].metadata["document_id"] == 7
    assert payload.relations[0].metadata["source_document_ref"] == "capitolato.pdf"


def test_build_graphify_enrichment_payload_keeps_candidate_review_relations(
    tmp_path: Path,
) -> None:
    path = tmp_path / "graph.json"
    path.write_text(
        """
        {
          "nodes": [
            {"id": "a", "label": "ISO 27001", "source_file": "capitolato.md"},
            {"id": "b", "label": "SLA", "source_file": "capitolato.md"}
          ],
          "links": [
            {"source": "a", "target": "b", "relation": "supports", "confidence": "INFERRED", "confidence_score": 0.70}
          ]
        }
        """,
        encoding="utf-8",
    )

    payload = build_graphify_enrichment_payload(path, tender_id=42)

    assert len(payload.relations) == 1
    assert payload.relations[0].review_state == "review"
    assert payload.relations[0].active_for_retrieval is False
