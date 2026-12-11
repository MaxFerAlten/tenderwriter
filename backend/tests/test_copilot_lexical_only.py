from __future__ import annotations

import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from app.models import RagLexicalChunk
from app.rag.chunker import ChunkMetadata, TextChunk
from app.rag.engine import (
    HybridRAGEngine,
    LLMRoute,
    QueryMode,
    RAGQuery,
    RetrievedContext,
)
from app.rag.sparse_retriever import SparseRetriever


class _MemorySession:
    def __init__(self, rows=None):
        self.added = []
        self.statements = []
        self.rows = rows or []

    async def execute(self, statement):
        self.statements.append(statement)
        return SimpleNamespace(scalars=lambda: iter(self.rows))

    def add(self, row):
        self.added.append(row)

    async def flush(self):
        return None


class _NoDenseCalls:
    def set_lexical_document_keys(self, document_keys):
        self.document_keys = set(document_keys)

    def search(self, **kwargs):
        raise AssertionError(f"Dense retrieval must not run: {kwargs!r}")


class _NoGraphCalls:
    async def search(self, **kwargs):
        raise AssertionError(f"Graph retrieval must not run: {kwargs!r}")


class _NoRerankCalls:
    def rerank(self, **kwargs):
        raise AssertionError(f"Cross-encoder reranking must not run: {kwargs!r}")


class CopilotLexicalOnlyTests(unittest.IsolatedAsyncioTestCase):
    def test_sparse_retrieval_returns_match_for_single_document_corpus(self) -> None:
        sparse = SparseRetriever()
        sparse.build_index(
            ["Il capitolato richiede ISO-27001."],
            [{"document_id": 1, "doc_type": "tender"}],
        )

        results = sparse.search("ISO-27001")

        self.assertEqual(len(results), 1)
        self.assertEqual(results[0].score, 1.0)

    async def test_engine_initialization_does_not_load_embedder(self) -> None:
        engine = HybridRAGEngine()
        dense = Mock()
        dense.initialize = AsyncMock()
        graph = Mock()
        graph.initialize = AsyncMock()

        with (
            patch("app.rag.engine.get_embedder", side_effect=AssertionError("unexpected embedder")),
            patch("app.rag.engine.DenseRetriever", return_value=dense),
            patch("app.rag.engine.GraphRetriever", return_value=graph),
            patch("app.rag.engine.Reranker"),
            patch("app.rag.engine.Generator"),
            patch.object(engine, "_bootstrap_sparse_retriever", new=AsyncMock()),
        ):
            await engine.initialize(db_session=object())

        self.assertIsNone(engine.embedder)
        self.assertIsNone(engine.chunker.embedder)

    async def test_lexical_indexing_persists_without_embedder_or_dense_calls(self) -> None:
        engine = HybridRAGEngine()
        engine._initialized = True
        engine.sparse_retriever = SparseRetriever()
        engine.sparse_retriever.build_index(
            ["Unrelated background document."],
            [{"document_id": 99, "doc_type": "reference"}],
        )
        engine.dense_retriever = _NoDenseCalls()
        session = _MemorySession()
        chunks = [
            TextChunk(
                text="La gara richiede la certificazione ISO-9001.",
                metadata=ChunkMetadata(
                    document_id=41,
                    doc_type="tender",
                    tender_id=9,
                    chunk_index=0,
                ),
            )
        ]

        with patch("app.rag.engine.get_embedder", side_effect=AssertionError("unexpected embedder")):
            point_ids = await engine.index_chunks_for_mode(
                chunks,
                indexing_mode="lexical_only",
                db_session=session,
            )

        self.assertEqual(point_ids, [])
        self.assertEqual(len(session.added), 1)
        stored = session.added[0]
        self.assertIsInstance(stored, RagLexicalChunk)
        self.assertEqual(stored.document_key, "tender:41")
        self.assertEqual(stored.metadata_json["retrieval_mode"], "lexical_only")
        results = engine.sparse_retriever.search(
            "ISO-9001",
            filters={"tender_id": 9, "doc_type": "tender"},
        )
        self.assertEqual([result.text for result in results], [chunks[0].text])

    async def test_bootstrap_restores_persisted_lexical_chunks(self) -> None:
        rows = [
            RagLexicalChunk(
                collection_name="documents",
                document_key="tender:55",
                text="Il fornitore deve avere certificazione ISO-27001.",
                chunk_index=0,
                metadata_json={"document_id": 55, "doc_type": "tender", "tender_id": 13},
            ),
            RagLexicalChunk(
                collection_name="documents",
                document_key="reference:56",
                text="Documento secondario sui requisiti generali.",
                chunk_index=0,
                metadata_json={"document_id": 56, "doc_type": "reference"},
            ),
        ]
        engine = HybridRAGEngine()
        engine.sparse_retriever = SparseRetriever()

        await engine._bootstrap_sparse_retriever(db_session=_MemorySession(rows=rows))

        results = engine.sparse_retriever.search(
            "ISO-27001",
            filters={"tender_id": 13},
        )
        self.assertEqual([result.metadata["document_key"] for result in results], ["tender:55"])
        self.assertEqual(engine._lexical_document_keys, {"tender:55", "reference:56"})

    async def test_copilot_query_refreshes_lexical_rows_written_by_another_worker(self) -> None:
        row = RagLexicalChunk(
            collection_name="documents",
            document_key="tender:61",
            text="Il capitolato impone la norma ISO-54321.",
            chunk_index=0,
            metadata_json={"document_id": 61, "doc_type": "tender"},
        )

        class _VersionedSession:
            def __init__(self):
                self.calls = 0

            async def execute(self, statement):
                del statement
                self.calls += 1
                if self.calls == 1:
                    return SimpleNamespace(one=lambda: (1, 1))
                return SimpleNamespace(scalars=lambda: iter([row]))

        engine = HybridRAGEngine()
        engine.sparse_retriever = SparseRetriever()
        engine.sparse_retriever.build_index(
            ["Old in-memory chunk."],
            [{"document_id": 60, "doc_type": "tender"}],
        )
        engine._sparse_index_bootstrapped = True
        engine._lexical_store_version = (None, 0)

        await engine._refresh_sparse_index_if_needed(db_session=_VersionedSession())

        results = engine.sparse_retriever.search("ISO-54321")
        self.assertEqual([result.metadata["document_key"] for result in results], ["tender:61"])

    async def test_copilot_query_uses_sparse_only_and_skips_embedding_and_reranker(self) -> None:
        engine = HybridRAGEngine()
        engine.sparse_retriever = SparseRetriever()
        engine.sparse_retriever.build_index(
            [
                "La gara richiede certificazione ISO-9001.",
                "Una nota descrive i tempi di consegna.",
            ],
            [
                {"document_id": 8, "doc_type": "tender", "tender_id": 3},
                {"document_id": 9, "doc_type": "tender", "tender_id": 3},
            ],
        )
        engine.dense_retriever = _NoDenseCalls()
        engine.graph_retriever = _NoGraphCalls()
        engine.reranker = _NoRerankCalls()
        rag_query = RAGQuery(
            text="ISO-9001",
            mode=QueryMode.WRITE_SECTION,
            route_key="global",
            external_target_provider="copilot",
            retrievers={"dense": True, "sparse": False, "graph": True},
        )

        self.assertEqual(
            engine._resolve_retriever_selection(rag_query),
            {"dense": False, "sparse": True, "graph": False},
        )
        with patch("app.rag.engine.get_embedder", side_effect=AssertionError("unexpected embedder")):
            with patch.object(engine, "_rewrite_copilot_lexical_query", new=AsyncMock(return_value=None)):
                retrieved = await engine._retrieve_context_and_sources(rag_query)

        self.assertEqual(len(retrieved.sources), 1)
        self.assertIn("ISO-9001", retrieved.sources[0]["text"])

    async def test_global_copilot_target_routes_generation_without_anonymizer(self) -> None:
        engine = HybridRAGEngine()
        external_generator = Mock()
        engine._get_external_generator = Mock(return_value=external_generator)
        query = RAGQuery(
            text="Find the submission deadline.",
            route_key="global",
            external_target_provider="copilot",
            external_target_url="http://host.docker.internal:8091",
            anonymizer_enabled_override=False,
        )

        generator, variables, route, anonymized, session_id, _ = (
            await engine._prepare_generation_route(query, {"query": query.text})
        )

        self.assertIs(generator, external_generator)
        self.assertEqual(variables, {"query": query.text})
        self.assertEqual(route, LLMRoute.EXTERNAL)
        self.assertFalse(anonymized)
        self.assertIsNone(session_id)
        engine._get_external_generator.assert_called_once_with(query)

    async def test_global_copilot_target_still_uses_anonymizer_when_enabled(self) -> None:
        engine = HybridRAGEngine()
        external_generator = Mock()
        engine._get_external_generator = Mock(return_value=external_generator)
        engine._anonymize_prompt_variables = AsyncMock(
            return_value=({"query": "redacted query"}, "safe-session")
        )
        query = RAGQuery(
            text="Find the submission deadline.",
            route_key="global",
            external_target_provider="copilot",
            external_target_url="http://host.docker.internal:8091",
            anonymizer_enabled_override=True,
        )

        generator, variables, route, anonymized, session_id, _ = (
            await engine._prepare_generation_route(query, {"query": query.text})
        )

        self.assertIs(generator, external_generator)
        self.assertEqual(variables, {"query": "redacted query"})
        self.assertEqual(route, LLMRoute.EXTERNAL_ANONYMIZED)
        self.assertTrue(anonymized)
        self.assertEqual(session_id, "safe-session")

    async def test_qa_fallback_explains_inactive_copilot_and_keeps_retrieved_sources(self) -> None:
        engine = HybridRAGEngine()
        source = {"text": "Submission is due on 30 June.", "metadata": {"source": "sparse"}}
        engine.ensure_initialized = AsyncMock()
        engine._retrieve_context_and_sources = AsyncMock(
            return_value=RetrievedContext(context=source["text"], sources=[source])
        )
        engine._resolve_template = Mock(
            return_value=("general_qa", {"query": "When is the deadline?", "context": source["text"]})
        )
        engine._prepare_generation_route = AsyncMock(
            return_value=(
                Mock(model="copilot-app-session"),
                {"query": "When is the deadline?", "context": source["text"]},
                LLMRoute.EXTERNAL,
                False,
                None,
                False,
            )
        )
        engine._fit_context_for_generator = Mock(return_value=source["text"])
        engine._generate = AsyncMock(
            side_effect=RuntimeError(
                'OpenAI-compatible chat generation failed with status 503: '
                '{"error":{"code":"copilot_session_not_active"}}'
            )
        )

        result = await engine.query(
            RAGQuery(
                text="When is the deadline?",
                mode=QueryMode.QA,
                language="it",
                route_key="global",
                external_target_provider="copilot",
            )
        )

        self.assertIn("Sessione Copilot non attiva", result.answer)
        self.assertIn("Mostro solo le fonti recuperate", result.answer)
        self.assertEqual(result.sources, [source])

    def test_external_copilot_generator_uses_the_private_bridge_secret(self) -> None:
        engine = HybridRAGEngine()
        query = RAGQuery(
            text="test",
            route_key="global",
            external_target_provider="copilot",
            external_target_url="http://host.docker.internal:8091",
            external_target_model="copilot-app-session",
            external_target_timeout_ms=120_000,
        )

        with (
            patch("app.rag.engine.settings.copilot_cli_secret", "private-bridge-secret"),
            patch("app.rag.engine.Generator") as generator_type,
        ):
            engine._get_external_generator(query)

        generator_type.assert_called_once_with(
            base_url="http://host.docker.internal:8091",
            model="copilot-app-session",
            provider="copilot",
            api_key="private-bridge-secret",
            timeout=120,
        )

    def test_non_copilot_query_keeps_existing_retriever_selection(self) -> None:
        engine = HybridRAGEngine()
        selection = engine._resolve_retriever_selection(
            RAGQuery(text="Find evidence", external_target_provider="openrouter")
        )
        self.assertEqual(selection, {"dense": True, "sparse": True, "graph": True})


if __name__ == "__main__":
    unittest.main()
