import importlib.util
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from sqlalchemy.dialects import postgresql

from app.models import (
    Document,
    GraphfyEnrichmentRun,
    GraphfyEnrichmentStatus,
    IngestionStatus,
    Tender,
)
from app.services import graphfy_enrichment_runs as graphfy_runs
from app.services.graphfy_enrichment_runs import (
    ACTIVE_GRAPHFY_STATUSES,
    build_run_summary,
    can_start_graphfy_run,
    mark_run_stage,
)

MIGRATION_PATH = (
    Path(__file__).resolve().parents[1]
    / "migrations"
    / "versions"
    / "20260522_0016_graphfy_enrichment_runs.py"
)


def _load_graphfy_migration():
    spec = importlib.util.spec_from_file_location(
        "graphfy_enrichment_runs_migration",
        MIGRATION_PATH,
    )
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class _EmptyInspector:
    def get_table_names(self) -> list[str]:
        return []


class _RecordingOp:
    def __init__(self) -> None:
        self.bind = object()
        self.tables = []
        self.indexes = []

    def get_bind(self):
        return self.bind

    def create_table(self, table_name, *elements) -> None:
        self.tables.append((table_name, elements))

    def create_index(self, *args, **kwargs) -> None:
        self.indexes.append((args, kwargs))


class _ScalarsResult:
    def __init__(self, values: list[object]) -> None:
        self._values = values

    def all(self) -> list[object]:
        return self._values


class _QueryResult:
    def __init__(
        self,
        *,
        scalar: object | None = None,
        scalar_values: list[object] | None = None,
        rows: list[tuple[object, object]] | None = None,
    ) -> None:
        self._scalar = scalar
        self._scalar_values = scalar_values or []
        self._rows = rows or []

    def scalar_one_or_none(self) -> object | None:
        return self._scalar

    def scalars(self) -> _ScalarsResult:
        return _ScalarsResult(self._scalar_values)

    def all(self) -> list[tuple[object, object]]:
        return self._rows


def _compiled_sql(statement) -> str:
    return " ".join(
        str(
            statement.compile(
                dialect=postgresql.dialect(),
                compile_kwargs={"literal_binds": True},
            )
        ).split()
    )


def _document_row(document_id: int) -> SimpleNamespace:
    return SimpleNamespace(
        id=document_id,
        filename=f"document-{document_id}.pdf",
        tender_id=42,
        ingestion_status=IngestionStatus.COMPLETED,
        ingestion_progress=100,
        storage_object_name=None,
        file_url=None,
        graphfy_enrichment_runs=[],
    )


def _run_row(run_id: int, document_id: int) -> SimpleNamespace:
    now = datetime(2026, 5, 22, 10, 30, tzinfo=timezone.utc)
    return SimpleNamespace(
        id=run_id,
        document_id=document_id,
        tender_id=42,
        status=GraphfyEnrichmentStatus.COMPLETED,
        stage="completed",
        progress=100.0,
        minio_bucket=None,
        minio_object_name=None,
        graph_json_sha256=None,
        relations_imported=0,
        error_message=None,
        created_at=now,
        started_at=now,
        completed_at=now,
        metadata_json={},
    )


def test_graphfy_enrichment_status_values_are_stable() -> None:
    assert [status.value for status in GraphfyEnrichmentStatus] == [
        "queued",
        "preparing_corpus",
        "running_graphfy",
        "uploading_minio",
        "importing_neo4j",
        "completed",
        "failed",
        "cancelled",
    ]


def test_graphfy_enrichment_run_model_links_document_and_tender() -> None:
    assert GraphfyEnrichmentRun.__tablename__ == "graphfy_enrichment_runs"
    assert Document.graphfy_enrichment_runs.property.mapper.class_ is GraphfyEnrichmentRun
    assert Tender.graphfy_enrichment_runs.property.mapper.class_ is GraphfyEnrichmentRun

    columns = GraphfyEnrichmentRun.__table__.columns
    assert columns["document_id"].nullable is False
    assert columns["tender_id"].nullable is False
    assert columns["status"].default.arg == GraphfyEnrichmentStatus.QUEUED
    assert columns["progress"].default.arg == 0.0
    assert columns["relations_imported"].default.arg == 0


def test_graphfy_enrichment_migration_reuses_created_enum_without_auto_create(
    monkeypatch,
) -> None:
    migration = _load_graphfy_migration()
    fake_op = _RecordingOp()
    enum_instances = []

    class RecordingEnum(postgresql.ENUM):
        def __init__(self, *args, **kwargs) -> None:
            super().__init__(*args, **kwargs)
            self.create_calls = []
            enum_instances.append(self)

        def create(self, bind=None, checkfirst=True) -> None:
            self.create_calls.append((bind, checkfirst))

    monkeypatch.setattr(migration, "op", fake_op)
    monkeypatch.setattr(migration.sa, "inspect", lambda bind: _EmptyInspector())
    monkeypatch.setattr(migration.postgresql, "ENUM", RecordingEnum)

    migration.upgrade()

    assert [enum.create_calls for enum in enum_instances].count([(fake_op.bind, True)]) == 1
    assert len(fake_op.tables) == 1

    table_name, elements = fake_op.tables[0]
    columns = {element.name: element for element in elements if hasattr(element, "type")}
    assert table_name == "graphfy_enrichment_runs"
    assert columns["status"].type.name == "graphfyenrichmentstatus"
    assert columns["status"].type.create_type is False


def test_active_graphfy_statuses_block_parallel_runs() -> None:
    expected_statuses = {
        GraphfyEnrichmentStatus.QUEUED,
        GraphfyEnrichmentStatus.PREPARING_CORPUS,
        GraphfyEnrichmentStatus.RUNNING_GRAPHFY,
        GraphfyEnrichmentStatus.UPLOADING_MINIO,
        GraphfyEnrichmentStatus.IMPORTING_NEO4J,
    }
    assert expected_statuses == ACTIVE_GRAPHFY_STATUSES


def test_can_start_requires_enabled_flag_completed_ingestion_and_no_active_run() -> None:
    document = SimpleNamespace(ingestion_status=IngestionStatus.COMPLETED, tender_id=42)
    assert can_start_graphfy_run(document, latest_run=None, feature_enabled=True) == (True, None)

    assert can_start_graphfy_run(document, latest_run=None, feature_enabled=False) == (
        False,
        "Graphfy enrichment is disabled by configuration.",
    )

    document.ingestion_status = IngestionStatus.PROCESSING
    assert can_start_graphfy_run(document, latest_run=None, feature_enabled=True) == (
        False,
        "Normal ingestion must be completed before Graphfy enrichment.",
    )

    document.ingestion_status = IngestionStatus.COMPLETED
    latest_run = SimpleNamespace(status=GraphfyEnrichmentStatus.RUNNING_GRAPHFY)
    assert can_start_graphfy_run(document, latest_run=latest_run, feature_enabled=True) == (
        False,
        "A Graphfy enrichment run is already active for this document.",
    )


def test_mark_run_stage_sets_stage_progress_and_timestamps() -> None:
    run = SimpleNamespace(
        status=GraphfyEnrichmentStatus.QUEUED,
        stage="queued",
        progress=0.0,
        started_at=None,
        completed_at=None,
        error_message=None,
        metadata_json={},
    )

    mark_run_stage(
        run,
        GraphfyEnrichmentStatus.RUNNING_GRAPHFY,
        progress=20,
        metadata_patch={"graphify_command": "graphify /tmp/corpus --no-viz"},
    )

    assert run.status == GraphfyEnrichmentStatus.RUNNING_GRAPHFY
    assert run.stage == "running_graphfy"
    assert run.progress == 20
    assert run.started_at is not None
    assert run.completed_at is None
    assert run.metadata_json["graphify_command"] == "graphify /tmp/corpus --no-viz"

    mark_run_stage(run, GraphfyEnrichmentStatus.COMPLETED, progress=100)
    assert run.completed_at is not None


def test_build_run_summary_serializes_enum_and_dates() -> None:
    now = datetime(2026, 5, 22, 10, 30, tzinfo=timezone.utc)
    run = SimpleNamespace(
        id=9,
        document_id=123,
        tender_id=42,
        status=GraphfyEnrichmentStatus.COMPLETED,
        stage="completed",
        progress=100.0,
        minio_bucket="documents",
        minio_object_name="graphfy/tenders/42/documents/123/runs/9/graph.json",
        graph_json_sha256="a" * 64,
        relations_imported=81,
        error_message=None,
        created_at=now,
        started_at=now,
        completed_at=now,
        metadata_json={"node_count": 10, "edge_count": 81},
    )

    summary = build_run_summary(run)

    assert summary["id"] == 9
    assert summary["status"] == "completed"
    assert summary["progress"] == 100.0
    assert summary["relations_imported"] == 81
    assert summary["completed_at"] == now.isoformat()


@pytest.mark.asyncio
async def test_create_graphfy_enrichment_run_locks_document_then_refreshes(monkeypatch) -> None:
    document = _document_row(123)
    document.storage_object_name = "uploads/document-123.pdf"
    db = SimpleNamespace(
        execute=AsyncMock(
            side_effect=[
                _QueryResult(scalar=document),
                _QueryResult(scalar=None),
            ]
        ),
        add=Mock(),
        commit=AsyncMock(),
        refresh=AsyncMock(),
    )

    monkeypatch.setattr(graphfy_runs, "_feature_enabled", lambda: True)

    run = await graphfy_runs.create_graphfy_enrichment_run(
        db,
        document_id=document.id,
        created_by=7,
    )

    lock_statement = db.execute.await_args_list[0].args[0]
    latest_statement = db.execute.await_args_list[1].args[0]

    assert "FROM documents" in _compiled_sql(lock_statement)
    assert "FOR UPDATE" in _compiled_sql(lock_statement)
    assert (
        "ORDER BY graphfy_enrichment_runs.created_at DESC, "
        "graphfy_enrichment_runs.id DESC"
    ) in _compiled_sql(latest_statement)
    assert db.execute.await_count == 2
    db.add.assert_called_once_with(run)
    db.commit.assert_awaited_once()
    db.refresh.assert_awaited_once_with(run)
    assert run.document_id == document.id
    assert run.created_by == 7
    assert run.metadata_json == {"source_document_ref": "uploads/document-123.pdf"}


@pytest.mark.asyncio
async def test_get_latest_runs_for_documents_uses_row_number_window_and_returns_mapping() -> None:
    latest_run = _run_row(91, 5)
    db = SimpleNamespace(execute=AsyncMock(return_value=_QueryResult(scalar_values=[latest_run])))

    latest_by_document = await graphfy_runs.get_latest_runs_for_documents(db, [5, 8])

    statement = db.execute.await_args.args[0]
    sql = _compiled_sql(statement)

    assert latest_by_document == {5: latest_run}
    assert (
        "row_number() OVER (PARTITION BY graphfy_enrichment_runs.document_id "
        "ORDER BY graphfy_enrichment_runs.created_at DESC, "
        "graphfy_enrichment_runs.id DESC)"
    ) in sql
    assert "anon_1.run_rank = 1" in sql


@pytest.mark.asyncio
async def test_list_document_enrichment_rows_uses_bounded_latest_run_lookup(monkeypatch) -> None:
    documents = [_document_row(1), _document_row(2)]
    latest_run = _run_row(92, documents[1].id)
    db = SimpleNamespace(
        execute=AsyncMock(
            return_value=_QueryResult(
                rows=[
                    (documents[0], "Tender Alpha"),
                    (documents[1], "Tender Alpha"),
                ]
            )
        )
    )
    requested_document_ids = []

    async def fake_latest_runs(db_arg, document_ids):
        assert db_arg is db
        requested_document_ids.extend(document_ids)
        return {latest_run.document_id: latest_run}

    monkeypatch.setattr(graphfy_runs, "_feature_enabled", lambda: True)
    monkeypatch.setattr(
        graphfy_runs,
        "get_latest_runs_for_documents",
        fake_latest_runs,
        raising=False,
    )

    rows = await graphfy_runs.list_document_enrichment_rows(db, limit=25)

    statement = db.execute.await_args.args[0]

    assert requested_document_ids == [1, 2]
    assert not statement._with_options
    assert rows[0]["latest_run"] is None
    assert rows[1]["latest_run"]["id"] == latest_run.id
