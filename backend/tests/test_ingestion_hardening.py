"""Regression tests for ingestion pipeline hardening fixes.

Covers: idempotent re-indexing (delete-before-index), deterministic
knowledge-graph entity IDs, empty-parse failure surfacing, embedder
singleton, and per-task resource disposal.
"""

from __future__ import annotations

import hashlib
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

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

# Pin the real module at collection time: sibling rag suites install a fake
# app.rag.embedder via sys.modules.setdefault, which would otherwise shadow
# get_embedder for the singleton test when collected in the same run.
import app.rag.embedder  # noqa: E402, F401
from app.ingestion.pipeline import IngestionPipeline, _stable_entity_id
from app.rag.chunker import ChunkMetadata, TextChunk


class _OrderRecordingRagEngine:
    """Fake engine recording the order of delete/index calls."""

    def __init__(self) -> None:
        self.generator = None
        self.events: list[tuple[str, object]] = []

    def chunk_and_embed(self, text: str, metadata: ChunkMetadata) -> list[TextChunk]:
        return [TextChunk(text=text, metadata=metadata)]

    def delete_document_chunks(self, document_id: int, collection: str = "documents", doc_type: str | None = None) -> None:
        self.events.append(("delete", document_id))

    def index_chunks(self, chunks: list[TextChunk]) -> list[str]:
        self.events.append(("index", len(chunks)))
        return [f"point-{index}" for index, _ in enumerate(chunks)]


class DeleteBeforeIndexTests(unittest.IsolatedAsyncioTestCase):
    async def test_ingest_file_deletes_existing_chunks_before_indexing(self) -> None:
        rag_engine = _OrderRecordingRagEngine()
        pipeline = IngestionPipeline(rag_engine)
        elements = [
            {
                "type": "Text",
                "text": "The supplier must provide a delivery schedule.",
                "metadata": {"page_number": 1},
            },
        ]

        with patch.object(pipeline, "_parse_document", return_value=elements):
            stats = await pipeline.ingest_file(
                file_path="/tmp/doc.pdf",
                document_id=42,
                doc_type="general",
            )

        self.assertEqual(stats["chunks"], 1)
        self.assertIn(("delete", 42), rag_engine.events)
        delete_pos = rag_engine.events.index(("delete", 42))
        index_pos = next(
            position
            for position, event in enumerate(rag_engine.events)
            if event[0] == "index"
        )
        self.assertLess(delete_pos, index_pos)


class _FakeGenerator:
    def __init__(self, payload: str) -> None:
        self.payload = payload

    async def generate(self, template, variables, temperature=0.1):
        del template, variables, temperature
        return SimpleNamespace(text=self.payload)


class _FakeGraphRetriever:
    def __init__(self) -> None:
        self.projects: list[dict] = []
        self.members: list[dict] = []

    async def add_project(self, project: dict) -> None:
        self.projects.append(project)

    async def add_team_member(self, member: dict) -> None:
        self.members.append(member)


class StableEntityIdTests(unittest.IsolatedAsyncioTestCase):
    def test_stable_entity_id_is_deterministic_sha1(self) -> None:
        # Unscoped ids hash "<scope>|<name>" with an empty scope.
        expected_digest = hashlib.sha1(b"|acme project").hexdigest()[:16]
        self.assertEqual(
            _stable_entity_id("proj", "Acme Project"), f"proj_{expected_digest}"
        )
        self.assertEqual(
            _stable_entity_id("proj", "  acme project  "), f"proj_{expected_digest}"
        )
        self.assertNotEqual(
            _stable_entity_id("proj", "Acme Project"),
            _stable_entity_id("proj", "Other Project"),
        )

    async def test_extract_and_graph_assigns_stable_entity_ids(self) -> None:
        payload = (
            '{"projects": [{"name": "Acme Project"}],'
            ' "team_members": [{"name": "Jane Doe"}],'
            ' "clients": [], "certifications": []}'
        )
        graph = _FakeGraphRetriever()
        rag_engine = SimpleNamespace(
            generator=_FakeGenerator(payload),
            graph_retriever=graph,
        )
        pipeline = IngestionPipeline(rag_engine)

        entity_count = await pipeline._extract_and_graph("text", "proposal", {})

        self.assertEqual(entity_count, 2)
        self.assertEqual(
            graph.projects[0]["id"], _stable_entity_id("proj", "Acme Project")
        )
        self.assertEqual(
            graph.members[0]["id"], _stable_entity_id("member", "Jane Doe")
        )


class EmptyIngestionFailureTests(unittest.TestCase):
    def test_empty_status_produces_failure_message(self) -> None:
        from app.tasks import _empty_ingestion_failure_message

        message = _empty_ingestion_failure_message({"status": "empty", "chunks": 0})
        self.assertIsInstance(message, str)
        self.assertTrue(message)

    def test_completed_status_produces_no_failure(self) -> None:
        from app.tasks import _empty_ingestion_failure_message

        self.assertIsNone(_empty_ingestion_failure_message({"status": "completed"}))
        self.assertIsNone(_empty_ingestion_failure_message(None))


class EmbedderSingletonTests(unittest.TestCase):
    def test_get_embedder_returns_same_instance(self) -> None:
        from app.rag.embedder import get_embedder

        self.assertIs(get_embedder(), get_embedder())


class _FakeDbEngine:
    def __init__(self) -> None:
        self.disposed = False

    async def dispose(self) -> None:
        self.disposed = True


class TaskResourceDisposalTests(unittest.IsolatedAsyncioTestCase):
    async def test_task_db_sessionmaker_disposes_engine(self) -> None:
        import app.tasks as tasks_module

        fake_engine = _FakeDbEngine()
        with patch.object(
            tasks_module, "create_async_engine", return_value=fake_engine
        ):
            async with tasks_module.task_db_sessionmaker() as factory:
                self.assertIsNotNone(factory)
                self.assertFalse(fake_engine.disposed)
        self.assertTrue(fake_engine.disposed)

    async def test_task_db_sessionmaker_disposes_engine_on_error(self) -> None:
        import app.tasks as tasks_module

        fake_engine = _FakeDbEngine()
        with patch.object(
            tasks_module, "create_async_engine", return_value=fake_engine
        ):
            with self.assertRaises(RuntimeError):
                async with tasks_module.task_db_sessionmaker():
                    raise RuntimeError("boom")
        self.assertTrue(fake_engine.disposed)


class SparseBootstrapTests(unittest.IsolatedAsyncioTestCase):
    def _patched_engine(self):
        import app.rag.engine as engine_module

        patches = [
            patch.object(engine_module, "get_embedder", return_value=object()),
            patch.object(engine_module, "SemanticChunker"),
            patch.object(engine_module, "DenseRetriever"),
            patch.object(engine_module, "SparseRetriever"),
            patch.object(engine_module, "GraphRetriever"),
            patch.object(engine_module, "RankFusion"),
            patch.object(engine_module, "Reranker"),
            patch.object(engine_module, "Generator"),
        ]
        return engine_module, patches

    async def test_initialize_skips_sparse_bootstrap_when_disabled(self) -> None:
        engine_module, patches = self._patched_engine()
        engine = engine_module.HybridRAGEngine()
        for item in patches:
            self.enterContext(item)
        with patch.object(engine, "_bootstrap_sparse_retriever") as bootstrap:
            await engine.initialize(bootstrap_sparse=False)
        bootstrap.assert_not_called()

    async def test_initialize_bootstraps_sparse_by_default(self) -> None:
        engine_module, patches = self._patched_engine()
        engine = engine_module.HybridRAGEngine()
        for item in patches:
            self.enterContext(item)
        with patch.object(engine, "_bootstrap_sparse_retriever") as bootstrap:
            await engine.initialize()
        bootstrap.assert_called_once()


if __name__ == "__main__":
    unittest.main()
