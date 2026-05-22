import pytest

pytestmark = pytest.mark.skip(
    reason=(
        "Superseded by tests/test_rag_toscana_golden_regression.py. "
        "This test measured retrieval metrics on stubbed retrievers and never "
        "exercised the LLM generator, which allowed the 2026-05-22 generation "
        "regression to land green."
    )
)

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

import app.api.rag as rag_module
from app.api.rag import RAGQueryRequest, rag_query
from app.rag.engine import HybridRAGEngine, QueryMode
from app.services.rag_retrieval_evaluation import (
    RetrievalEvaluationCase,
    evaluate_retrieval_baseline,
)


class _Hit(SimpleNamespace):
    pass


class _StaticRetriever:
    def __init__(self, hits):
        self._hits = list(hits)
        self.search = Mock(side_effect=self._search)

    def _search(self, *args, top_k=None, **kwargs):
        del args, kwargs
        return self._hits[:top_k]


class _StaticGraphRetriever:
    def __init__(self, hits):
        self._hits = list(hits)
        self.search = AsyncMock(side_effect=self._search)

    async def _search(self, *args, top_k=None, **kwargs):
        del args, kwargs
        return self._hits[:top_k]


class _PassthroughFusion:
    def fuse(self, dense_results=None, sparse_results=None, graph_results=None, top_k=None):
        fused = []
        for source_name, results in (
            ("dense", dense_results or []),
            ("sparse", sparse_results or []),
            ("graph", graph_results or []),
        ):
            for item in results:
                fused.append(
                    _Hit(
                        text=item["text"],
                        score=item["score"],
                        metadata=item["metadata"],
                        sources=[source_name],
                        source_scores={source_name: item["score"]},
                    )
                )
        return fused[:top_k]


class _TraceDb:
    def __init__(self) -> None:
        self.added = []
        self.commit_calls = 0

    async def execute(self, statement):
        del statement
        return None

    def add(self, item) -> None:
        self.added.append(item)

    async def flush(self) -> None:
        for item in self.added:
            if item.__class__.__name__ == "RAGSearchSession" and item.id is None:
                item.id = 701

    async def commit(self) -> None:
        self.commit_calls += 1


class _FakePolicy:
    route_key = "global"
    tender_id = None
    anonymizer_enabled = False
    target_base_url = None
    target_model = None
    target_provider = None
    target_api_key = None
    target_id = None
    target_timeout_ms = None
    mode = "internal"

    def as_dict(self) -> dict[str, object]:
        return {"mode": self.mode}


def _build_engine() -> HybridRAGEngine:
    engine = HybridRAGEngine()
    engine._initialized = True
    engine.dense_retriever = _StaticRetriever(
        [
            _Hit(
                text="Gara servizi cloud per PA locale. Stazione appaltante Comune Alfa.",
                score=0.71,
                metadata={"coverage_slot": "identification", "page_number": 1},
            )
        ]
    )
    engine.sparse_retriever = _StaticRetriever(
        [
            _Hit(
                text="Requisiti minimi: help desk, monitoraggio e rendicontazione mensile.",
                score=0.74,
                metadata={"coverage_slot": "requirements", "page_number": 8},
            )
        ]
    )
    engine.graph_retriever = _StaticGraphRetriever(
        [
            _Hit(
                text=(
                    "Graphify relation: SLA mensile 99,5% IMPACTS Penali contrattuali "
                    "del 2% sul canone."
                ),
                score=0.96,
                metadata={
                    "entity_type": "GraphifyRelation",
                    "coverage_slot": "sla_penalties",
                    "relation_uid": "graphify:sla-penali",
                    "source_node": "SLA mensile 99,5%",
                    "target_node": "Penali contrattuali 2%",
                    "relation_type": "IMPACTS",
                    "confidence_score": 0.96,
                    "page_number": 12,
                    "source_document_ref": "capitolato.pdf",
                },
            )
        ]
    )
    engine.reranker = SimpleNamespace(rerank=lambda query, results, top_k=None: results[:top_k])
    return engine


class RagGraphifyE2EImprovementTests(unittest.IsolatedAsyncioTestCase):
    async def test_graphify_enriched_retrieval_improves_metrics_without_regressing_baseline(
        self,
    ) -> None:
        case = RetrievalEvaluationCase(
            case_id="e2e-sla-penali",
            query="riassumi la gara con focus su SLA e penali",
            expected_answer_keywords=("SLA", "Penali", "2%"),
            source_pages=(12,),
            ontology_domain="performance",
            difficulty="graphify-e2e",
        )
        engine = _build_engine()

        with (
            patch("app.rag.engine.settings.rag_inference_accumulator_enabled", True),
            patch.object(engine, "_build_rank_fusion_for_query", return_value=_PassthroughFusion()),
        ):
            baseline = await evaluate_retrieval_baseline(
                engine,
                [case],
                top_k=3,
                precision_k=3,
                retrievers={"dense": True, "sparse": True, "graph": False},
            )
            enriched = await evaluate_retrieval_baseline(
                engine,
                [case],
                top_k=3,
                precision_k=3,
                retrievers={"dense": True, "sparse": True, "graph": True},
            )

        self.assertGreater(enriched.recall_at_k, baseline.recall_at_k)
        self.assertGreater(enriched.precision_at_k, baseline.precision_at_k)
        self.assertGreater(enriched.average_coverage_score, baseline.average_coverage_score)
        self.assertLess(enriched.critical_missing_count, baseline.critical_missing_count)
        self.assertEqual(enriched.graph_case_count, 1)
        self.assertEqual(enriched.graph_path_case_count, 1)

    async def test_rag_query_e2e_returns_coverage_and_persists_trace(self) -> None:
        engine = _build_engine()
        request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(rag_engine=engine)))
        db = _TraceDb()

        with (
            patch("app.rag.engine.settings.rag_inference_accumulator_enabled", True),
            patch.object(rag_module.settings, "rag_inference_accumulator_enabled", True),
            patch.object(engine, "_build_rank_fusion_for_query", return_value=_PassthroughFusion()),
            patch.object(
                rag_module,
                "_resolve_runtime_privacy_policy",
                AsyncMock(return_value=_FakePolicy()),
            ),
            patch.object(rag_module, "_audit_rag_result", AsyncMock()),
        ):
            response = await rag_query(
                data=RAGQueryRequest(
                    query="riassumi la gara con focus su SLA e penali",
                    mode=QueryMode.SEARCH.value,
                    route_key="global",
                    save_history=False,
                    top_k=3,
                    retrievers={"dense": True, "sparse": True, "graph": True},
                ),
                request=request,
                current_user=SimpleNamespace(id=7, role="user"),
                db=db,
            )

        self.assertIsNotNone(response.coverage)
        assert response.coverage is not None
        self.assertGreater(response.coverage.score, 0)
        self.assertEqual(response.trace_id, 701)
        self.assertIn("RAGSearchSession", {item.__class__.__name__ for item in db.added})
        relation_facets = [
            facet for facet in response.coverage.facets if facet.key == "sla_penalties"
        ]
        self.assertEqual(relation_facets[0].relation_count, 1)


if __name__ == "__main__":
    unittest.main()
