import asyncio
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

from app.services.graphify_enrichment import build_graphify_enrichment_payload


def test_import_payload_calls_graph_retriever_upsert(tmp_path: Path) -> None:
    path = tmp_path / "graph.json"
    path.write_text(
        """
        {
          "nodes": [
            {"id": "a", "label": "SLA", "source_file": "capitolato.md", "source_location": "L10"},
            {"id": "b", "label": "Penali", "source_file": "capitolato.md", "source_location": "L20"}
          ],
          "links": [
            {"source": "a", "target": "b", "relation": "impacts", "confidence": "EXTRACTED", "confidence_score": 1.0}
          ]
        }
        """,
        encoding="utf-8",
    )
    payload = build_graphify_enrichment_payload(path, tender_id=42)
    graph = SimpleNamespace(upsert_graphify_relation=AsyncMock())

    imported = asyncio.run(payload.import_into(graph))

    assert imported == 1
    graph.upsert_graphify_relation.assert_awaited_once()
