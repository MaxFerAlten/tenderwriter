"""Regression tests for the ingestion bugs documented in bug/000.md."""

from __future__ import annotations

import ast
import os
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]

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
# app.rag.dense_retriever via sys.modules.setdefault, which would otherwise
# shadow build_point_id for the point-id tests when collected in the same run.
import app.rag.dense_retriever  # noqa: E402, F401


def _function_source(path: Path, func_name: str) -> str:
    tree = ast.parse(path.read_text())
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == func_name:
            return ast.get_source_segment(path.read_text(), node)
    raise AssertionError(f"{func_name} not found in {path}")


class TestEnqueueAfterCommit:
    def test_upload_endpoint_commits_before_enqueuing_celery_task(self):
        source = _function_source(
            BACKEND_DIR / "app" / "api" / "tenders.py", "import_tender_document"
        )
        delay_pos = source.index("index_document_task.delay")
        commit_pos = source.index("await db.commit()")
        assert commit_pos < delay_pos, (
            "Document must be committed before enqueuing the Celery task, "
            "otherwise the worker can run before the row is visible."
        )

    def test_worker_retries_when_document_row_missing(self):
        source = _function_source(BACKEND_DIR / "app" / "tasks.py", "index_document_task")
        assert '"not_found"' in source, (
            "index_document_task must surface a missing Document row as a "
            "retryable outcome instead of returning success."
        )
        not_found_pos = source.index('outcome == "not_found"')
        assert "self.retry" in source[not_found_pos:], (
            "the not_found branch must trigger self.retry"
        )


class TestMinioKeyUniqueness:
    def test_same_filename_same_tender_yields_distinct_object_keys(self):
        from app.utils.naming import get_tender_upload_path

        key_a = get_tender_upload_path(
            user_prefix="mario", tender_title="Gara", tender_id=7,
            filename="bando.pdf", document_id=101,
        )
        key_b = get_tender_upload_path(
            user_prefix="mario", tender_title="Gara", tender_id=7,
            filename="bando.pdf", document_id=102,
        )
        assert key_a != key_b
        assert "bando.pdf" in key_a and "bando.pdf" in key_b
        assert "/uploaded/101/bando.pdf" in key_a
        assert "/uploaded/102/bando.pdf" in key_b


class _FakeEngineForIngestText:
    """Records delete/index calls; returns one chunk per call."""

    def __init__(self):
        self.delete_calls: list[tuple] = []
        self.indexed_chunks: list = []

    def chunk_and_embed(self, text, metadata):
        from app.rag.chunker import TextChunk

        return [TextChunk(text=text, metadata=metadata)]

    def delete_document_chunks(self, document_id, collection="documents", doc_type=None):
        self.delete_calls.append((document_id, doc_type))

    def index_chunks(self, chunks, collection="documents"):
        self.indexed_chunks.extend(chunks)
        return [f"pid-{i}" for i in range(len(chunks))]


class TestIngestTextReplacesAndKeepsMetadata:
    async def test_ingest_text_deletes_previous_version_scoped_by_doc_type(self):
        from app.ingestion.pipeline import IngestionPipeline

        engine = _FakeEngineForIngestText()
        pipeline = IngestionPipeline(engine)
        await pipeline.ingest_text(
            text="v1", document_id=42, doc_type="proposal_section",
            metadata={"proposal_id": 9, "section_id": 42, "source": "onlyoffice"},
        )
        await pipeline.ingest_text(
            text="v2", document_id=42, doc_type="proposal_section",
            metadata={"proposal_id": 9, "section_id": 42, "source": "onlyoffice"},
        )
        assert engine.delete_calls == [(42, "proposal_section"), (42, "proposal_section")]

    async def test_ingest_text_preserves_caller_metadata_in_chunk_extra(self):
        from app.ingestion.pipeline import IngestionPipeline

        engine = _FakeEngineForIngestText()
        pipeline = IngestionPipeline(engine)
        await pipeline.ingest_text(
            text="hello", document_id=42, doc_type="proposal_section",
            metadata={"proposal_id": 9, "section_id": 42, "source": "onlyoffice"},
        )
        extra = engine.indexed_chunks[0].metadata.extra
        assert extra.get("proposal_id") == 9
        assert extra.get("section_id") == 42
        assert extra.get("source") == "onlyoffice"


class TestStableEntityIdScoping:
    def test_same_name_different_scope_gets_different_id(self):
        from app.ingestion.pipeline import _stable_entity_id

        id_t1 = _stable_entity_id("member", "Mario Rossi", scope=1)
        id_t2 = _stable_entity_id("member", "Mario Rossi", scope=2)
        assert id_t1 != id_t2

    def test_same_name_same_scope_is_stable(self):
        from app.ingestion.pipeline import _stable_entity_id

        assert _stable_entity_id("proj", "Alpha", scope=7) == _stable_entity_id(
            "proj", "Alpha", scope=7
        )


class TestDuplicateSectionTitles:
    def test_repeated_headings_keep_both_bodies(self):
        from app.ingestion.pipeline import IngestionPipeline

        pipeline = IngestionPipeline(_FakeEngineForIngestText())
        elements = [
            {"type": "Title", "text": "Requirements", "metadata": {}},
            {"type": "Text", "text": "first body", "metadata": {}},
            {"type": "Title", "text": "Requirements", "metadata": {}},
            {"type": "Text", "text": "second body", "metadata": {}},
        ]
        full_text, sections = pipeline._structure_elements(elements)
        assert "first body" in sections["Requirements"]
        assert "second body" in sections["Requirements"]
        assert "first body" in full_text and "second body" in full_text


class TestDeterministicPointIds:
    def test_point_id_is_stable_for_same_chunk_identity(self):
        from app.rag.dense_retriever import build_point_id

        a = build_point_id({"document_id": 42, "doc_type": "tender", "chunk_index": 3})
        b = build_point_id({"document_id": 42, "doc_type": "tender", "chunk_index": 3})
        c = build_point_id({"document_id": 42, "doc_type": "proposal_section", "chunk_index": 3})
        assert a == b
        assert a != c

    def test_point_id_random_without_document_identity(self):
        from app.rag.dense_retriever import build_point_id

        assert build_point_id({}) != build_point_id({})


class _FakeScalars:
    def __init__(self, items):
        self._items = items

    def all(self):
        return self._items

    def first(self):
        return self._items[0] if self._items else None


class _FakeResult:
    def __init__(self, items):
        self._items = items

    def scalars(self):
        return _FakeScalars(self._items)


class _FakeStagingSession:
    """Async-session stand-in: returns canned rows, records adds."""

    def __init__(self, existing_runs=(), existing_candidates=()):
        self.existing_runs = list(existing_runs)
        self.existing_candidates = list(existing_candidates)
        self.added = []

    def add(self, obj):
        self.added.append(obj)

    async def flush(self):
        for i, obj in enumerate(self.added):
            if getattr(obj, "id", None) is None:
                obj.id = 1000 + i

    async def execute(self, stmt):
        text = str(stmt).lower()
        if "requirement_extraction_runs" in text:
            return _FakeResult(self.existing_runs)
        return _FakeResult(self.existing_candidates)


class TestStagingIdempotency:
    async def test_same_dedupe_key_reuses_existing_run(self):
        from types import SimpleNamespace

        from app.services.requirement_candidates import (
            stage_extracted_requirement_candidates,
        )

        prior_run = SimpleNamespace(
            id=5, tender_id=7, metadata_json={"dedupe_key": "task-abc"}, candidate_count=1
        )
        db = _FakeStagingSession(existing_runs=[prior_run])
        run, staged = await stage_extracted_requirement_candidates(
            db,
            tender_id=7,
            actor_id=None,
            source_document_ref="ref",
            filename="bando.pdf",
            extraction_method="llm",
            candidates=[{"summary": "Bidders must hold ISO 9001 certification."}],
            dedupe_key="task-abc",
        )
        assert run is prior_run
        assert not any(
            type(obj).__name__ == "RequirementExtractionRun" for obj in db.added
        ), "must not create a second extraction run for the same dedupe_key"


class TestDomainEventIdempotency:
    async def test_same_dedupe_key_skips_republish(self):
        from types import SimpleNamespace
        from unittest.mock import AsyncMock

        from app.services.kpi_reason_engine import publish_domain_event

        prior_event = SimpleNamespace(
            id=3,
            tender_id=7,
            event_type="tender_document_ingested",
            payload_json={"dedupe_key": "task-abc:tender_document_ingested"},
        )
        db = _FakeStagingSession(existing_runs=[], existing_candidates=[prior_event])
        client = SimpleNamespace(publish_event=AsyncMock())

        event = await publish_domain_event(
            db,
            tender_id=7,
            event_type="tender_document_ingested",
            payload={"document_id": 42},
            dedupe_key="task-abc:tender_document_ingested",
            client=client,
        )
        assert event is prior_event
        client.publish_event.assert_not_called()
        assert db.added == []

    async def test_sync_wrapper_forwards_dedupe_key(self):
        import inspect

        from app.services.kpi_reason_engine import sync_tender_and_publish_event

        signature = inspect.signature(sync_tender_and_publish_event)
        assert "dedupe_key" in signature.parameters, (
            "sync_tender_and_publish_event must accept and forward dedupe_key, "
            "otherwise tender_document_ingested duplicates on Celery retries"
        )
        source = inspect.getsource(sync_tender_and_publish_event)
        assert "dedupe_key=dedupe_key" in source


class TestCitationProvenance:
    def test_extractor_ref_prefers_minio_object_over_temp_path(self):
        from app.ingestion.pipeline import resolve_source_document_ref

        ref = resolve_source_document_ref(
            metadata={
                "source_document_ref": "tenders/mario/Gara_7/uploaded/42/bando.pdf",
                "original_filename": "bando.pdf",
            },
            file_path="/tmp/tmpabc123.pdf",
        )
        assert ref == "tenders/mario/Gara_7/uploaded/42/bando.pdf"

    def test_extractor_ref_falls_back_to_file_path(self):
        from app.ingestion.pipeline import resolve_source_document_ref

        assert resolve_source_document_ref(metadata={}, file_path="/tmp/x.pdf") == "/tmp/x.pdf"

    def test_whitespace_only_filename_falls_back_to_file_path(self):
        from app.ingestion.pipeline import resolve_source_document_ref

        ref = resolve_source_document_ref(
            metadata={"original_filename": "   "}, file_path="/tmp/t.pdf"
        )
        assert ref == "/tmp/t.pdf"


class TestParserErrorClassification:
    def test_parser_exception_raises_instead_of_returning_empty(self, monkeypatch):
        import sys
        import types as _types

        import pytest as _pytest

        from app.ingestion.pipeline import DocumentParsingError, IngestionPipeline

        # Force the unstructured import to succeed but partitioning to blow up.
        fake_partition_mod = _types.ModuleType("unstructured.partition.auto")

        def _boom(**kwargs):
            raise RuntimeError("simulated infra failure")

        fake_partition_mod.partition = _boom
        fake_unstructured = _types.ModuleType("unstructured")
        fake_partition_pkg = _types.ModuleType("unstructured.partition")
        monkeypatch.setitem(sys.modules, "unstructured", fake_unstructured)
        monkeypatch.setitem(sys.modules, "unstructured.partition", fake_partition_pkg)
        monkeypatch.setitem(sys.modules, "unstructured.partition.auto", fake_partition_mod)

        pipeline = IngestionPipeline(_FakeEngineForIngestText())
        with _pytest.raises(DocumentParsingError):
            pipeline._parse_document("/tmp/whatever.docx")
