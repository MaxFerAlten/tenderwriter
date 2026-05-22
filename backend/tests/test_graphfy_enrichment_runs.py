import importlib.util
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

from sqlalchemy.dialects import postgresql

from app.models import (
    Document,
    GraphfyEnrichmentRun,
    GraphfyEnrichmentStatus,
    IngestionStatus,
    Tender,
)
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
