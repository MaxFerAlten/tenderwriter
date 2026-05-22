import asyncio
import os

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
        if "parameters_" in kwargs:
            raise AssertionError("session.run() must not receive parameters_")
        if kwargs:
            raise AssertionError(f"Unexpected Neo4j kwargs: {kwargs}")
        if parameters is None:
            raise AssertionError("Missing session.run parameter dict")
        self.run_calls.append({"statement": statement, "parameters": parameters})
        return _FakeCursor(self.records)


class _FakeDriver:
    def __init__(self, sessions):
        self._sessions = list(sessions)

    def session(self):
        return self._sessions.pop(0)


def test_evidence_chunk_search_passes_keywords_limit_and_tender_id():
    session = _FakeSession(
        [
            {
                "c": {
                    "id": "chunk-1",
                    "text": "ISO 27001 obbligatoria.",
                    "tender_id": "42",
                    "page_number": 36,
                    "ontology_domain": "compliance",
                }
            }
        ]
    )
    retriever = GraphRetriever()
    retriever._driver = _FakeDriver([session])

    results = asyncio.run(
        retriever._search_evidence_chunks(
            "certificazione ISO",
            top_k=3,
            filters={"tender_id": "42", "graph_ontology_domain": "CERTIFICAZIONI"},
        )
    )

    assert results[0].entity_type == "EvidenceChunk"
    assert session.run_calls[0]["parameters"]["tender_id"] == "42"
    assert session.run_calls[0]["parameters"]["limit"] == 9
    assert "keywords" in session.run_calls[0]["parameters"]
    assert "any(kw IN $keywords" in session.run_calls[0]["statement"]


def test_tender_project_member_and_requirement_paths_use_session_parameter_dicts():
    tender_session = _FakeSession(
        [{"t": {"id": "42", "title": "Gara Toscana"}, "requirements": []}]
    )
    project_session = _FakeSession([])
    member_session = _FakeSession([])
    requirement_session = _FakeSession(
        [
            {
                "r": {
                    "id": "req-1",
                    "text": "Certificazione ISO richiesta.",
                    "tender_id": "42",
                    "ontology_domain": "compliance",
                    "page_number": 36,
                },
                "t": {"id": "42", "title": "Gara Toscana"},
            }
        ]
    )

    retriever = GraphRetriever()
    retriever._driver = _FakeDriver(
        [tender_session, project_session, member_session, requirement_session]
    )

    tender = asyncio.run(retriever._search_tenders("riassumi", 5, {"tender_id": "42"}))
    projects = asyncio.run(retriever._search_projects("sanita", 4, None))
    members = asyncio.run(retriever._search_team_members("architect", 4, None))
    requirements = asyncio.run(
        retriever._search_requirements(
            "certificazione",
            5,
            {"tender_id": "42", "graph_ontology_domain": "CERTIFICAZIONI"},
        )
    )

    assert tender[0].entity_type == "Tender"
    assert projects == []
    assert members == []
    assert requirements[0].entity_type == "Requirement"
    assert tender_session.run_calls[0]["parameters"] == {"tender_id": "42"}
    assert project_session.run_calls[0]["parameters"] == {"query": "sanita", "top_k": 4}
    assert member_session.run_calls[0]["parameters"] == {"query": "architect", "top_k": 4}
    assert requirement_session.run_calls[0]["parameters"]["tender_id"] == "42"
    assert "any(kw IN keywords" in member_session.run_calls[0]["statement"]


def test_graphify_relation_search_returns_accumulator_ready_metadata():
    session = _FakeSession(
        [
            {
                "s": {
                    "id": "sla",
                    "label": "SLA mensile 99,5%",
                    "tender_id": "42",
                    "document_id": 7,
                    "source_document_ref": "capitolato.pdf",
                    "source_file": "capitolato.md",
                    "source_location": "L10",
                },
                "r": {
                    "relation_uid": "rel-sla-penali",
                    "relation_type": "IMPACTS",
                    "confidence": "EXTRACTED",
                    "confidence_score": 0.96,
                    "review_state": "accepted",
                    "active_for_retrieval": True,
                    "metadata_json": '{"source_location": "L10-L20"}',
                },
                "t": {
                    "id": "penali",
                    "label": "Penali contrattuali 2%",
                    "tender_id": "42",
                },
            }
        ]
    )
    retriever = GraphRetriever()
    retriever._driver = _FakeDriver([session])

    results = asyncio.run(
        retriever._search_graphify_relations(
            "SLA penali",
            top_k=5,
            filters={"tender_id": "42"},
        )
    )

    assert results[0].entity_type == "GraphifyRelation"
    assert "SLA mensile" in results[0].text
    assert "Penali contrattuali" in results[0].text
    assert results[0].metadata["coverage_slot"] == "sla_penalties"
    assert results[0].metadata["relation_uid"] == "rel-sla-penali"
    assert results[0].metadata["source_node"] == "SLA mensile 99,5%"
    assert results[0].metadata["target_node"] == "Penali contrattuali 2%"
    assert session.run_calls[0]["parameters"]["tender_id"] == "42"
    assert "GRAPHIFY_RELATION" in session.run_calls[0]["statement"]
