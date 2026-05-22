import importlib.util
from pathlib import Path

from sqlalchemy.dialects import postgresql

from app.models import (
    Document,
    GraphfyEnrichmentRun,
    GraphfyEnrichmentStatus,
    Tender,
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
