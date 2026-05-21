import asyncio
import os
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

from app.rag.graph_retriever import GraphRetriever, GraphSearchResult


class _FakeCursor:
    def __init__(self, records):
        self._records = records

    async def data(self):
        return self._records


class _FakeSession:
    def __init__(self, records):
        self.records = records
        self.run_calls = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def run(self, statement, parameters=None, **kwargs):
        if kwargs:
            raise AssertionError(f"Unexpected Neo4j kwargs: {kwargs}")
        self.run_calls.append({"statement": statement, "parameters": parameters})
        return _FakeCursor(self.records)


class _FakeDriver:
    def __init__(self, session):
        self.session_obj = session

    def session(self):
        return self.session_obj


def test_graphify_relation_search_returns_active_tender_scoped_paths() -> None:
    session = _FakeSession(
        [
            {
                "s": {"id": "sla", "label": "SLA", "tender_id": "42"},
                "t": {"id": "penali", "label": "Penali", "tender_id": "42"},
                "r": {
                    "relation_uid": "rel-1",
                    "relation_type": "IMPACTS",
                    "confidence": "EXTRACTED",
                    "confidence_score": 1.0,
                    "review_state": "active",
                    "active_for_retrieval": True,
                    "source_file": "capitolato.md",
                    "source_location": "L20",
                    "metadata_json": (
                        '{"document_id": 7, "source_document_ref": "capitolato.pdf"}'
                    ),
                },
            }
        ]
    )
    retriever = GraphRetriever()
    retriever._driver = _FakeDriver(session)

    results = asyncio.run(
        retriever._search_graphify_relations(
            "SLA penali",
            top_k=5,
            filters={"tender_id": "42"},
        )
    )

    assert len(results) == 1
    assert results[0].entity_type == "GraphifyRelation"
    assert "SLA --IMPACTS--> Penali" in results[0].text
    assert results[0].metadata["source"] == "graphify"
    assert results[0].metadata["tender_id"] == "42"
    assert results[0].metadata["document_id"] == 7
    assert results[0].metadata["source_document_ref"] == "capitolato.pdf"
    assert results[0].relationships == [
        {
            "type": "IMPACTS",
            "source": "SLA",
            "target": "Penali",
            "confidence": "EXTRACTED",
            "confidence_score": 1.0,
        }
    ]

    call = session.run_calls[0]
    assert "r.active_for_retrieval = true" in call["statement"]
    assert call["parameters"]["tender_id"] == "42"
    assert call["parameters"]["limit"] == 5
    assert "sla" in call["parameters"]["keywords"]


def test_graph_retriever_search_includes_graphify_relation_candidates() -> None:
    graphify_result = GraphSearchResult(
        text="SLA --IMPACTS--> Penali",
        score=1.0,
        metadata={"source": "graphify"},
        entity_type="GraphifyRelation",
        relationships=[],
    )
    retriever = GraphRetriever()
    retriever._search_evidence_chunks = AsyncMock(return_value=[])
    retriever._search_tenders = AsyncMock(return_value=[])
    retriever._search_projects = AsyncMock(return_value=[])
    retriever._search_team_members = AsyncMock(return_value=[])
    retriever._search_requirements = AsyncMock(return_value=[])
    retriever._search_graphify_relations = AsyncMock(return_value=[graphify_result])

    results = asyncio.run(
        retriever.search(
            "quali SLA impattano le penali",
            top_k=5,
            filters={"tender_id": "42"},
        )
    )

    assert results == [graphify_result]
    retriever._search_graphify_relations.assert_awaited_once()
