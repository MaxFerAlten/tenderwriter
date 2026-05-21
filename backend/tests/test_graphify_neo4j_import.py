import asyncio
import json
import os
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

_TEST_ENV = {
    "APP_SECRET_KEY": "alpha-key-123456789012345678901234567890",
    "ADMIN_PASSWORD": "test-admin-password-1234567890",
    "DATABASE_URL": "postgresql+asyncpg://tester:securepass@localhost:5432/tenderwriter",
    "NEO4J_PASSWORD": "test-neo4j-password-1234567890",
    "MINIO_SECRET_KEY": "test-minio-password-1234567890",
    "ONLYOFFICE_JWT_SECRET": "office-jwt-token-12345678901234567890",
}
for key, value in _TEST_ENV.items():
    os.environ.setdefault(key, value)

from app.rag.graph_retriever import GraphRetriever
from app.services.graphify_enrichment import build_graphify_enrichment_payload


class _FakeCursor:
    async def data(self):
        return []


class _FakeSession:
    def __init__(self):
        self.run_calls = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def run(self, statement, parameters=None, **kwargs):
        if kwargs:
            raise AssertionError(f"Unexpected Neo4j kwargs: {kwargs}")
        self.run_calls.append({"statement": statement, "parameters": parameters})
        return _FakeCursor()


class _FakeDriver:
    def __init__(self, session):
        self.session_obj = session

    def session(self):
        return self.session_obj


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
    call_payload = graph.upsert_graphify_relation.call_args.args[0]
    assert call_payload["tender_id"] == 42
    assert call_payload["relation_type"] == "IMPACTS"
    assert call_payload["active_for_retrieval"] is True


def test_graph_retriever_upserts_graphify_relation_with_stable_parameter_dict() -> None:
    session = _FakeSession()
    retriever = GraphRetriever()
    retriever._driver = _FakeDriver(session)

    asyncio.run(
        retriever.upsert_graphify_relation(
            {
                "tender_id": 42,
                "document_id": 7,
                "source_document_ref": "capitolato.pdf",
                "source_id": "sla",
                "target_id": "penali",
                "source_label": "SLA",
                "target_label": "Penali",
                "relation_type": "IMPACTS",
                "confidence": "EXTRACTED",
                "confidence_score": 1.0,
                "review_state": "active",
                "active_for_retrieval": True,
                "source_file": "capitolato.md",
                "source_location": "L20",
                "metadata": {"source": "graphify"},
            }
        )
    )

    call = session.run_calls[0]
    parameters = call["parameters"]
    assert "MERGE (s:GraphifyConcept" in call["statement"]
    assert parameters["tender_id"] == "42"
    assert parameters["document_id"] == 7
    assert parameters["relation_type"] == "IMPACTS"
    assert parameters["active_for_retrieval"] is True
    assert json.loads(parameters["metadata_json"]) == {"source": "graphify"}
