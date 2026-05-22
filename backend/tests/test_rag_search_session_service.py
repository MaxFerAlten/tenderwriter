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

from app.rag.inference_accumulator import (
    AccumulatedEvidence,
    AccumulatedFact,
    EvidenceSource,
    TenderInferenceAccumulator,
)
from app.services.rag_search_session_service import RAGSearchSessionService


class _FakeDb:
    def __init__(self) -> None:
        self.added = []
        self._next_id = 100

    def add(self, item) -> None:
        self.added.append(item)

    async def flush(self) -> None:
        for item in self.added:
            if item.__class__.__name__ == "RAGSearchSession" and item.id is None:
                item.id = self._next_id


async def test_persist_writes_session_facets_evidence_and_facts() -> None:
    acc = TenderInferenceAccumulator(tender_id=42, user_query="importi")
    acc.register_facet("amounts", "Importi", required=True, query_variants=[])
    acc.add_evidence(
        "amounts",
        AccumulatedEvidence(
            evidence_id="ev-1",
            source=EvidenceSource.SPARSE,
            text="Importo euro 10.500,00",
            score=0.9,
            metadata={"facet_key": "amounts"},
        ),
    )
    acc.add_fact(
        AccumulatedFact(
            fact_key="amount:base",
            facet_key="amounts",
            value="euro 10.500,00",
            normalized_value="10500.00",
            confidence=0.9,
            evidence_ids=["ev-1"],
            is_numeric_or_identifier=True,
        )
    )
    db = _FakeDb()

    trace_id = await RAGSearchSessionService().persist(db, acc, user_id=7)

    assert trace_id == 100
    assert {item.__class__.__name__ for item in db.added} >= {
        "RAGSearchSession",
        "RAGSearchFacetState",
        "RAGSearchEvidence",
        "RAGSearchFact",
    }
