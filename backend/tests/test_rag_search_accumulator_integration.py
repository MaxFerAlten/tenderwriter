import os
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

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

from app.rag.engine import HybridRAGEngine, QueryMode, RAGQuery


class RagSearchAccumulatorIntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def test_retrieve_context_adds_accumulator_coverage_when_enabled(self) -> None:
        engine = HybridRAGEngine()
        engine.dense_retriever = SimpleNamespace(search=Mock(return_value=[]))
        engine.sparse_retriever = SimpleNamespace(
            search=Mock(
                return_value=[
                    SimpleNamespace(
                        text="CIG A1B2C3D4E5. Importo euro 10.500,00. Durata 36 mesi.",
                        score=0.91,
                        metadata={"page_number": 4, "chunk_index": 1},
                    )
                ]
            )
        )
        engine.graph_retriever = SimpleNamespace(search=AsyncMock(return_value=[]))
        engine.reranker = SimpleNamespace(rerank=lambda query, results, top_k=None: results[:top_k])

        class PassthroughFusion:
            def fuse(self, dense_results=None, sparse_results=None, graph_results=None, top_k=None):
                return [
                    SimpleNamespace(
                        text=item["text"],
                        score=item["score"],
                        metadata=item["metadata"],
                        sources=["sparse"],
                        source_scores={"sparse": item["score"]},
                    )
                    for item in (sparse_results or [])
                ][:top_k]

        with patch("app.rag.engine.settings.rag_inference_accumulator_enabled", True), patch.object(
            engine, "_build_rank_fusion_for_query", return_value=PassthroughFusion()
        ):
            retrieved = await engine._retrieve_context_and_sources(
                RAGQuery(
                    text="descrivimi dettagliatamente ogni aspetto della gara",
                    mode=QueryMode.SEARCH,
                    tender_id=42,
                    top_k=5,
                    planning_coverage_config={"enabled": False},
                )
            )

        # build_for_prompt does not inject COVERAGE_START into the LLM context
        # (coverage is trace-only); verify the accumulator object and source
        # marking are still wired up correctly.
        assert retrieved.accumulator is not None
        assert any(source["metadata"].get("accumulator") for source in retrieved.sources)
