# ruff: noqa: E402
"""Tests for the full-document context mode (whole ingested PDF as context)."""

from __future__ import annotations

import os
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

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

from app.rag.engine import FULL_DOCUMENT_CONTEXT_CHAR_BUDGET, HybridRAGEngine, QueryMode, RAGQuery


def _chunk(text: str, index: int, section: str = "", filename: str = "doc.pdf") -> dict:
    return {
        "text": text,
        "metadata": {
            "document_id": 1,
            "chunk_index": index,
            "section_title": section,
            "filename": filename,
        },
    }


class FullDocumentMarkdownTests(unittest.TestCase):
    def test_builds_markdown_with_title_and_valid_section_headings(self) -> None:
        engine = HybridRAGEngine()
        chunks = [
            _chunk("Primo paragrafo.", 0, section="Cover"),  # too short -> no heading
            _chunk("Secondo paragrafo.", 1, section="1 Introduzioni e obiettivi"),
            _chunk("Terzo paragrafo.", 2, section="1 Introduzioni e obiettivi"),  # repeat -> no heading
            _chunk("", 3, section="Ignored"),  # empty text skipped
        ]

        markdown = engine._build_full_document_markdown(chunks, document_id=1)

        self.assertTrue(markdown.startswith("# doc.pdf"))
        self.assertIn("## 1 Introduzioni e obiettivi", markdown)
        self.assertNotIn("## Cover", markdown)
        self.assertEqual(markdown.count("## 1 Introduzioni e obiettivi"), 1)
        self.assertIn("Primo paragrafo.", markdown)
        self.assertIn("Secondo paragrafo.", markdown)
        self.assertIn("Terzo paragrafo.", markdown)
        self.assertNotIn("Ignored", markdown)

    def test_truncates_at_paragraph_boundary_and_marks_cut(self) -> None:
        engine = HybridRAGEngine()
        text = ("paragrafo " * 50 + "\n\n") * 200

        truncated = engine._truncate_at_paragraph_boundary(text, 500)

        self.assertLessEqual(len(truncated), 500 + len("[Documento troncato: supera il budget di contesto configurato.]") + 4)
        self.assertIn("[Documento troncato", truncated)

    def test_no_truncation_when_within_budget(self) -> None:
        engine = HybridRAGEngine()
        text = "corto"

        self.assertEqual(engine._truncate_at_paragraph_boundary(text, 100), text)


class FullDocumentRetrievalTests(unittest.IsolatedAsyncioTestCase):
    async def test_full_document_mode_uses_scrolled_chunks_as_context(self) -> None:
        engine = HybridRAGEngine()
        chunks = [
            _chunk("alpha beta gamma", 0, section="Sezione uno"),
            _chunk("delta epsilon zeta", 1, section="Sezione due"),
        ]
        dense_search = Mock(return_value=[])
        engine.dense_retriever = SimpleNamespace(
            scroll_document_chunks=Mock(return_value=chunks),
            search=dense_search,
        )

        retrieved = await engine._retrieve_context_and_sources(
            RAGQuery(
                text="riassumi il documento",
                mode=QueryMode.QA,
                document_id=1,
                context_mode="full_document",
            )
        )

        self.assertIn("# doc.pdf", retrieved.context)
        self.assertIn("alpha beta gamma", retrieved.context)
        self.assertIn("delta epsilon zeta", retrieved.context)
        self.assertIn("## Sezione uno", retrieved.context)
        # Sources come from the document-scoped dense search, not fusion.
        dense_search.assert_called_once()
        self.assertEqual(dense_search.call_args.kwargs["filters"], {"document_id": 1})

    async def test_falls_back_to_chunk_retrieval_when_no_chunks(self) -> None:
        engine = HybridRAGEngine()
        dense_search = Mock(return_value=[])
        engine.dense_retriever = SimpleNamespace(
            scroll_document_chunks=Mock(return_value=[]),
            search=dense_search,
        )
        engine.sparse_retriever = SimpleNamespace(search=Mock(return_value=[]))
        engine.graph_retriever = SimpleNamespace(search=AsyncMock(return_value=[]))
        engine.fusion = SimpleNamespace(fuse=lambda **_: [])
        engine.reranker = SimpleNamespace(rerank=lambda **_: [])

        retrieved = await engine._retrieve_context_and_sources(
            RAGQuery(
                text="quali certificazioni?",
                mode=QueryMode.SEARCH,
                document_id=1,
                context_mode="full_document",
            )
        )

        self.assertIsInstance(retrieved.context, str)
        dense_search.assert_called()

    async def test_scroll_failure_falls_back_to_chunk_retrieval(self) -> None:
        engine = HybridRAGEngine()
        dense_search = Mock(return_value=[])
        engine.dense_retriever = SimpleNamespace(
            scroll_document_chunks=Mock(side_effect=RuntimeError("qdrant down")),
            search=dense_search,
        )
        engine.sparse_retriever = SimpleNamespace(search=Mock(return_value=[]))
        engine.graph_retriever = SimpleNamespace(search=AsyncMock(return_value=[]))
        engine.fusion = SimpleNamespace(fuse=lambda **_: [])
        engine.reranker = SimpleNamespace(rerank=lambda **_: [])

        retrieved = await engine._retrieve_context_and_sources(
            RAGQuery(
                text="quali certificazioni?",
                mode=QueryMode.SEARCH,
                document_id=1,
                context_mode="full_document",
            )
        )

        self.assertIsInstance(retrieved.context, str)
        dense_search.assert_called()


class FullDocumentPolicyTests(unittest.TestCase):
    def test_procedure_guardrails_are_bypassed_in_full_document_mode(self) -> None:
        engine = HybridRAGEngine()
        query = RAGQuery(
            text="riassumi la gara",
            mode=QueryMode.QA,
            context_mode="full_document",
            guardrail_config={"enabled": True},
        )

        self.assertFalse(engine._query_uses_procedure_guardrails(query))

    def test_fit_context_keeps_full_document_intact_for_local_generator(self) -> None:
        engine = HybridRAGEngine()
        generator = SimpleNamespace(provider="llama")
        context = "paragrafo " * 5000  # ~45k chars, above the local budget

        fitted = engine._fit_context_for_generator(
            context,
            generator=generator,
            rag_query=RAGQuery(text="riassunto", context_mode="full_document"),
        )

        self.assertEqual(fitted, context.strip())

    def test_token_budget_raises_for_full_document_mode(self) -> None:
        engine = HybridRAGEngine()
        external = SimpleNamespace(provider="external-config")
        local = SimpleNamespace(provider="llama")

        external_budget = engine._default_generation_pass_token_budget(
            RAGQuery(text="riassumi il documento", context_mode="full_document"),
            generator=external,
        )
        local_budget = engine._default_generation_pass_token_budget(
            RAGQuery(text="riassumi il documento", context_mode="full_document"),
            generator=local,
        )

        self.assertGreaterEqual(external_budget, 6144)
        self.assertGreaterEqual(local_budget, 2048)


class FullDocumentBudgetTests(unittest.IsolatedAsyncioTestCase):
    async def test_context_is_truncated_to_the_configured_budget(self) -> None:
        engine = HybridRAGEngine()
        long_text = ("x" * 100 + "\n\n") * ((FULL_DOCUMENT_CONTEXT_CHAR_BUDGET // 102) + 10)
        chunks = [_chunk(long_text, 0, section="Sezione lunga")]
        engine.dense_retriever = SimpleNamespace(
            scroll_document_chunks=Mock(return_value=chunks),
            search=Mock(return_value=[]),
        )

        retrieved = await engine._retrieve_context_and_sources(
            RAGQuery(
                text="riassumi",
                mode=QueryMode.QA,
                document_id=1,
                context_mode="full_document",
            )
        )

        self.assertIn("[Documento troncato", retrieved.context)
        self.assertLess(len(retrieved.context), FULL_DOCUMENT_CONTEXT_CHAR_BUDGET + 200)


if __name__ == "__main__":
    unittest.main()
