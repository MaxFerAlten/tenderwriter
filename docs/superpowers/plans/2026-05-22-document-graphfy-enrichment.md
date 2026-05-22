# Document Graphfy Enrichment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an admin-only `/enrich-graphfy` workflow where each completed document ingestion can trigger a document-scoped Graphfy JSON generation, MinIO upload, and Neo4j import with visible progress.

**Architecture:** Add a durable `graphfy_enrichment_runs` table as the link between tender, document, MinIO artifact, and Neo4j import result. Keep the backend flow split into a thin API router, DB lifecycle helpers, and a Celery task that builds an isolated temporary corpus, runs the Graphify CLI, stores `graph.json`, then reuses the existing Graphify-to-Neo4j importer. Add a dense React admin page that polls the new API and starts one enrichment run per eligible document row.

**Tech Stack:** FastAPI, SQLAlchemy async ORM, Alembic, Celery, MinIO Python client, existing Graphify enrichment services, Neo4j GraphRetriever, React, TypeScript, Vite/Vitest, lucide-react.

---

## File Structure

- Modify `backend/app/models/__init__.py`
  - Add `GraphfyEnrichmentStatus`.
  - Add `GraphfyEnrichmentRun`.
  - Add `Document.graphfy_enrichment_runs` and `Tender.graphfy_enrichment_runs` relationships.
- Create `backend/migrations/versions/20260522_0016_graphfy_enrichment_runs.py`
  - Create the run table, indexes, enum, and safe downgrade.
- Create `backend/app/services/graphfy_enrichment_runs.py`
  - Own DB lifecycle and response-shaping helpers for runs and document rows.
- Create `backend/app/services/graphfy_document_enrichment.py`
  - Own corpus creation, Graphify CLI execution, `graph.json` validation, SHA-256, MinIO upload, and Neo4j import orchestration helpers.
- Create `backend/app/api/graphfy_enrichment.py`
  - Own admin endpoints under `/api/graphfy-enrichment`.
- Modify `backend/app/tasks.py`
  - Add `run_graphfy_enrichment_task(run_id)`.
- Modify `backend/app/main.py`
  - Register the new router.
- Create backend tests:
  - `backend/tests/test_graphfy_enrichment_runs.py`
  - `backend/tests/test_graphfy_document_enrichment.py`
  - `backend/tests/test_graphfy_enrichment_api.py`
  - Update `backend/tests/test_main_route_registration.py`
- Modify `frontend/src/api/client.ts`
  - Add Graphfy enrichment types and API methods.
- Create `frontend/src/pages/EnrichGraphfy.tsx`
  - Add the operational admin table.
- Modify `frontend/src/router/lazyRoutes.tsx`
  - Add lazy loader and likely admin preload route.
- Modify `frontend/src/App.tsx`
  - Add nav item and admin route guard.
- Create/update frontend tests:
  - `frontend/src/pages/EnrichGraphfy.test.tsx`
  - Update `frontend/src/router/lazyRoutes.test.ts`
  - Update `frontend/src/api/client.test.ts`

---

### Task 1: Persist Graphfy Enrichment Runs

**Files:**
- Modify: `backend/app/models/__init__.py`
- Create: `backend/migrations/versions/20260522_0016_graphfy_enrichment_runs.py`
- Test: `backend/tests/test_graphfy_enrichment_runs.py`

- [ ] **Step 1: Write failing model tests**

Create `backend/tests/test_graphfy_enrichment_runs.py`:

```python
from app.models import (
    Document,
    GraphfyEnrichmentRun,
    GraphfyEnrichmentStatus,
    Tender,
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
```

- [ ] **Step 2: Run the failing model tests**

Run:

```bash
cd backend
.venv/bin/python -m pytest -q tests/test_graphfy_enrichment_runs.py
```

Expected: fail with an import error for `GraphfyEnrichmentRun` or `GraphfyEnrichmentStatus`.

- [ ] **Step 3: Add model enum, relationships, and run table mapping**

In `backend/app/models/__init__.py`, add this enum after `IngestionStatus`:

```python
class GraphfyEnrichmentStatus(str, enum.Enum):
    QUEUED = "queued"
    PREPARING_CORPUS = "preparing_corpus"
    RUNNING_GRAPHFY = "running_graphfy"
    UPLOADING_MINIO = "uploading_minio"
    IMPORTING_NEO4J = "importing_neo4j"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"
```

Add this relationship to `Tender` near the existing `documents` relationship:

```python
    graphfy_enrichment_runs = relationship(
        "GraphfyEnrichmentRun",
        back_populates="tender",
        cascade="all, delete-orphan",
    )
```

Add this relationship to `Document` after `tender = relationship(...)`:

```python
    graphfy_enrichment_runs = relationship(
        "GraphfyEnrichmentRun",
        back_populates="document",
        cascade="all, delete-orphan",
        order_by="desc(GraphfyEnrichmentRun.created_at)",
    )
```

Add the model after `Document` and before `Chunk`:

```python
class GraphfyEnrichmentRun(Base):
    __tablename__ = "graphfy_enrichment_runs"

    id = Column(Integer, primary_key=True, index=True)
    tender_id = Column(
        Integer,
        ForeignKey("tenders.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    document_id = Column(
        Integer,
        ForeignKey("documents.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    status = Column(
        Enum(GraphfyEnrichmentStatus),
        default=GraphfyEnrichmentStatus.QUEUED,
        nullable=False,
        index=True,
    )
    stage = Column(String(64), nullable=False, default=GraphfyEnrichmentStatus.QUEUED.value)
    progress = Column(Float, nullable=False, default=0.0)
    minio_bucket = Column(String(255), nullable=True)
    minio_object_name = Column(String(1000), nullable=True)
    graph_json_sha256 = Column(String(64), nullable=True)
    relations_imported = Column(Integer, nullable=False, default=0)
    error_message = Column(Text, nullable=True)
    started_at = Column(DateTime(timezone=True), nullable=True)
    completed_at = Column(DateTime(timezone=True), nullable=True)
    created_by = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    metadata_json = Column(JSONB, default=dict)
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())

    tender = relationship("Tender", back_populates="graphfy_enrichment_runs")
    document = relationship("Document", back_populates="graphfy_enrichment_runs")
    creator = relationship("User", foreign_keys=[created_by])

    __table_args__ = (
        CheckConstraint(
            "progress >= 0 AND progress <= 100",
            name="ck_graphfy_enrichment_runs_progress_range",
        ),
    )
```

- [ ] **Step 4: Add Alembic migration**

Create `backend/migrations/versions/20260522_0016_graphfy_enrichment_runs.py`:

```python
"""add graphfy enrichment runs

Revision ID: 20260522_0016
Revises: 20260521_0015
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20260522_0016"
down_revision = "20260521_0015"
branch_labels = None
depends_on = None

STATUS_VALUES = (
    "queued",
    "preparing_corpus",
    "running_graphfy",
    "uploading_minio",
    "importing_neo4j",
    "completed",
    "failed",
    "cancelled",
)


def _has_table(inspector, table_name: str) -> bool:
    return table_name in inspector.get_table_names()


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if _has_table(inspector, "graphfy_enrichment_runs"):
        return

    status_enum = postgresql.ENUM(
        *STATUS_VALUES,
        name="graphfyenrichmentstatus",
        create_type=True,
    )
    status_enum.create(bind, checkfirst=True)

    op.create_table(
        "graphfy_enrichment_runs",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("tender_id", sa.Integer(), sa.ForeignKey("tenders.id", ondelete="CASCADE"), nullable=False),
        sa.Column("document_id", sa.Integer(), sa.ForeignKey("documents.id", ondelete="CASCADE"), nullable=False),
        sa.Column("status", status_enum, nullable=False, server_default="queued"),
        sa.Column("stage", sa.String(length=64), nullable=False, server_default="queued"),
        sa.Column("progress", sa.Float(), nullable=False, server_default="0"),
        sa.Column("minio_bucket", sa.String(length=255), nullable=True),
        sa.Column("minio_object_name", sa.String(length=1000), nullable=True),
        sa.Column("graph_json_sha256", sa.String(length=64), nullable=True),
        sa.Column("relations_imported", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_by", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("metadata_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default="{}"),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "progress >= 0 AND progress <= 100",
            name="ck_graphfy_enrichment_runs_progress_range",
        ),
    )
    op.create_index("ix_graphfy_enrichment_runs_tender_id", "graphfy_enrichment_runs", ["tender_id"])
    op.create_index("ix_graphfy_enrichment_runs_document_id", "graphfy_enrichment_runs", ["document_id"])
    op.create_index("ix_graphfy_enrichment_runs_status", "graphfy_enrichment_runs", ["status"])
    op.create_index(
        "ix_graphfy_enrichment_runs_document_created",
        "graphfy_enrichment_runs",
        ["document_id", "created_at"],
    )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if _has_table(inspector, "graphfy_enrichment_runs"):
        op.drop_index("ix_graphfy_enrichment_runs_document_created", table_name="graphfy_enrichment_runs")
        op.drop_index("ix_graphfy_enrichment_runs_status", table_name="graphfy_enrichment_runs")
        op.drop_index("ix_graphfy_enrichment_runs_document_id", table_name="graphfy_enrichment_runs")
        op.drop_index("ix_graphfy_enrichment_runs_tender_id", table_name="graphfy_enrichment_runs")
        op.drop_table("graphfy_enrichment_runs")

    status_enum = postgresql.ENUM(name="graphfyenrichmentstatus")
    status_enum.drop(bind, checkfirst=True)
```

- [ ] **Step 5: Run model tests**

Run:

```bash
cd backend
.venv/bin/python -m pytest -q tests/test_graphfy_enrichment_runs.py
```

Expected: `2 passed`.

- [ ] **Step 6: Commit Task 1**

Run:

```bash
git add backend/app/models/__init__.py backend/migrations/versions/20260522_0016_graphfy_enrichment_runs.py backend/tests/test_graphfy_enrichment_runs.py
git commit -m "feat: add graphfy enrichment run model"
```

---

### Task 2: Add Run Lifecycle and Document Row Helpers

**Files:**
- Create: `backend/app/services/graphfy_enrichment_runs.py`
- Test: `backend/tests/test_graphfy_enrichment_runs.py`

- [ ] **Step 1: Extend failing service tests**

Append to `backend/tests/test_graphfy_enrichment_runs.py`:

```python
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from app.models import IngestionStatus
from app.services.graphfy_enrichment_runs import (
    ACTIVE_GRAPHFY_STATUSES,
    GraphfyRunBlocked,
    build_run_summary,
    can_start_graphfy_run,
    mark_run_stage,
)


def test_active_graphfy_statuses_block_parallel_runs() -> None:
    assert ACTIVE_GRAPHFY_STATUSES == {
        GraphfyEnrichmentStatus.QUEUED,
        GraphfyEnrichmentStatus.PREPARING_CORPUS,
        GraphfyEnrichmentStatus.RUNNING_GRAPHFY,
        GraphfyEnrichmentStatus.UPLOADING_MINIO,
        GraphfyEnrichmentStatus.IMPORTING_NEO4J,
    }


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
```

- [ ] **Step 2: Run lifecycle tests to verify failure**

Run:

```bash
cd backend
.venv/bin/python -m pytest -q tests/test_graphfy_enrichment_runs.py
```

Expected: fail with `ModuleNotFoundError: No module named 'app.services.graphfy_enrichment_runs'`.

- [ ] **Step 3: Create the service helpers**

Create `backend/app/services/graphfy_enrichment_runs.py`:

```python
"""Lifecycle helpers for document-scoped Graphfy enrichment runs."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.config import settings
from app.models import (
    Document,
    GraphfyEnrichmentRun,
    GraphfyEnrichmentStatus,
    IngestionStatus,
    Tender,
)

ACTIVE_GRAPHFY_STATUSES = {
    GraphfyEnrichmentStatus.QUEUED,
    GraphfyEnrichmentStatus.PREPARING_CORPUS,
    GraphfyEnrichmentStatus.RUNNING_GRAPHFY,
    GraphfyEnrichmentStatus.UPLOADING_MINIO,
    GraphfyEnrichmentStatus.IMPORTING_NEO4J,
}


class GraphfyRunBlocked(ValueError):
    """Raised when an enrichment run cannot be started for a document."""


def _status_value(status: object) -> str:
    return status.value if hasattr(status, "value") else str(status)


def can_start_graphfy_run(
    document: Document,
    *,
    latest_run: GraphfyEnrichmentRun | None,
    feature_enabled: bool,
) -> tuple[bool, str | None]:
    if not feature_enabled:
        return False, "Graphfy enrichment is disabled by configuration."
    if not document.tender_id:
        return False, "Document must be linked to a tender before Graphfy enrichment."
    if _status_value(document.ingestion_status) != IngestionStatus.COMPLETED.value:
        return False, "Normal ingestion must be completed before Graphfy enrichment."
    if latest_run and latest_run.status in ACTIVE_GRAPHFY_STATUSES:
        return False, "A Graphfy enrichment run is already active for this document."
    return True, None


def mark_run_stage(
    run: GraphfyEnrichmentRun,
    status: GraphfyEnrichmentStatus,
    *,
    progress: float,
    metadata_patch: dict[str, Any] | None = None,
    error_message: str | None = None,
) -> None:
    now = datetime.now(timezone.utc)
    run.status = status
    run.stage = status.value
    run.progress = float(progress)
    run.error_message = error_message
    if run.started_at is None and status != GraphfyEnrichmentStatus.QUEUED:
        run.started_at = now
    if status in {
        GraphfyEnrichmentStatus.COMPLETED,
        GraphfyEnrichmentStatus.FAILED,
        GraphfyEnrichmentStatus.CANCELLED,
    }:
        run.completed_at = now
    if metadata_patch:
        run.metadata_json = {**(run.metadata_json or {}), **metadata_patch}


def build_run_summary(run: GraphfyEnrichmentRun | None) -> dict[str, Any] | None:
    if run is None:
        return None
    return {
        "id": run.id,
        "document_id": run.document_id,
        "tender_id": run.tender_id,
        "status": _status_value(run.status),
        "stage": run.stage,
        "progress": float(run.progress or 0.0),
        "minio_bucket": run.minio_bucket,
        "minio_object_name": run.minio_object_name,
        "graph_json_sha256": run.graph_json_sha256,
        "relations_imported": int(run.relations_imported or 0),
        "error_message": run.error_message,
        "created_at": run.created_at.isoformat() if run.created_at else None,
        "started_at": run.started_at.isoformat() if run.started_at else None,
        "completed_at": run.completed_at.isoformat() if run.completed_at else None,
        "metadata_json": run.metadata_json or {},
    }


def build_document_row(
    document: Document,
    tender_title: str | None,
    latest_run: GraphfyEnrichmentRun | None,
) -> dict[str, Any]:
    can_start, blocked_reason = can_start_graphfy_run(
        document,
        latest_run=latest_run,
        feature_enabled=settings.rag_graphify_enrichment_enabled,
    )
    return {
        "document_id": document.id,
        "filename": document.filename,
        "tender_id": document.tender_id,
        "tender_title": tender_title,
        "ingestion_status": _status_value(document.ingestion_status),
        "ingestion_progress": float(document.ingestion_progress or 0.0),
        "latest_run": build_run_summary(latest_run),
        "can_start": can_start,
        "blocked_reason": blocked_reason,
    }


async def get_latest_run_for_document(
    db: AsyncSession,
    document_id: int,
) -> GraphfyEnrichmentRun | None:
    result = await db.execute(
        select(GraphfyEnrichmentRun)
        .where(GraphfyEnrichmentRun.document_id == document_id)
        .order_by(desc(GraphfyEnrichmentRun.created_at), desc(GraphfyEnrichmentRun.id))
        .limit(1)
    )
    return result.scalar_one_or_none()


async def list_document_enrichment_rows(
    db: AsyncSession,
    *,
    limit: int = 200,
) -> list[dict[str, Any]]:
    result = await db.execute(
        select(Document, Tender.title.label("tender_title"))
        .join(Tender, Document.tender_id == Tender.id)
        .options(selectinload(Document.graphfy_enrichment_runs))
        .order_by(desc(Document.created_at))
        .limit(limit)
    )
    rows: list[dict[str, Any]] = []
    for document, tender_title in result:
        latest_run = next(iter(document.graphfy_enrichment_runs or []), None)
        rows.append(build_document_row(document, tender_title, latest_run))
    return rows


async def create_graphfy_enrichment_run(
    db: AsyncSession,
    *,
    document_id: int,
    created_by: int | None,
) -> GraphfyEnrichmentRun:
    result = await db.execute(
        select(Document)
        .options(selectinload(Document.graphfy_enrichment_runs))
        .where(Document.id == document_id)
    )
    document = result.scalar_one_or_none()
    if document is None:
        raise GraphfyRunBlocked("Document not found.")

    latest_run = next(iter(document.graphfy_enrichment_runs or []), None)
    can_start, blocked_reason = can_start_graphfy_run(
        document,
        latest_run=latest_run,
        feature_enabled=settings.rag_graphify_enrichment_enabled,
    )
    if not can_start:
        raise GraphfyRunBlocked(blocked_reason or "Graphfy enrichment cannot be started.")

    run = GraphfyEnrichmentRun(
        tender_id=document.tender_id,
        document_id=document.id,
        created_by=created_by,
        status=GraphfyEnrichmentStatus.QUEUED,
        stage=GraphfyEnrichmentStatus.QUEUED.value,
        progress=0.0,
        metadata_json={
            "source_document_ref": document.storage_object_name or document.filename,
        },
    )
    db.add(run)
    await db.commit()
    await db.refresh(run)
    return run


async def get_graphfy_enrichment_run(
    db: AsyncSession,
    run_id: int,
) -> GraphfyEnrichmentRun | None:
    result = await db.execute(
        select(GraphfyEnrichmentRun).where(GraphfyEnrichmentRun.id == run_id)
    )
    return result.scalar_one_or_none()
```

- [ ] **Step 4: Run lifecycle tests**

Run:

```bash
cd backend
.venv/bin/python -m pytest -q tests/test_graphfy_enrichment_runs.py
```

Expected: all tests in this file pass.

- [ ] **Step 5: Commit Task 2**

Run:

```bash
git add backend/app/services/graphfy_enrichment_runs.py backend/tests/test_graphfy_enrichment_runs.py
git commit -m "feat: add graphfy enrichment run lifecycle"
```

---

### Task 3: Build Document Graphfy Executor Helpers

**Files:**
- Create: `backend/app/services/graphfy_document_enrichment.py`
- Test: `backend/tests/test_graphfy_document_enrichment.py`

- [ ] **Step 1: Write failing executor tests**

Create `backend/tests/test_graphfy_document_enrichment.py`:

```python
import asyncio
import hashlib
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.services.graphfy_document_enrichment import (
    GraphfyExecutionError,
    build_graphfy_object_name,
    compute_graph_json_stats,
    import_graph_json_into_neo4j,
    prepare_document_corpus,
    run_graphify_cli,
    upload_graph_json_to_minio,
)


def test_build_graphfy_object_name_is_document_and_run_scoped() -> None:
    assert build_graphfy_object_name(tender_id=42, document_id=123, run_id=9) == (
        "graphfy/tenders/42/documents/123/runs/9/graph.json"
    )


def test_prepare_document_corpus_uses_existing_chunks(tmp_path: Path) -> None:
    document = SimpleNamespace(
        id=123,
        filename="capitolato.pdf",
        chunks=[
            SimpleNamespace(chunk_index=2, section_title="B", text="Secondo blocco"),
            SimpleNamespace(chunk_index=1, section_title="A", text="Primo blocco"),
        ],
        storage_bucket=None,
        storage_object_name=None,
    )

    source_path = prepare_document_corpus(document, tmp_path)

    assert source_path == tmp_path / "source.md"
    content = source_path.read_text(encoding="utf-8")
    assert "# capitolato.pdf" in content
    assert "## A" in content
    assert content.index("Primo blocco") < content.index("Secondo blocco")


def test_compute_graph_json_stats_validates_nodes_and_links(tmp_path: Path) -> None:
    graph_path = tmp_path / "graph.json"
    graph_path.write_text(
        '{"nodes":[{"id":"a"},{"id":"b"}],"links":[{"source":"a","target":"b"}]}',
        encoding="utf-8",
    )

    stats = compute_graph_json_stats(graph_path)

    assert stats["node_count"] == 2
    assert stats["edge_count"] == 1
    assert stats["sha256"] == hashlib.sha256(graph_path.read_bytes()).hexdigest()


def test_compute_graph_json_stats_rejects_missing_output(tmp_path: Path) -> None:
    with pytest.raises(GraphfyExecutionError, match="graph.json was not created"):
        compute_graph_json_stats(tmp_path / "missing.json")


def test_run_graphify_cli_finds_graph_json_created_under_work_dir(tmp_path: Path) -> None:
    def fake_runner(command, cwd, timeout, capture_output, text, check):
        out_dir = Path(cwd) / "graphify-out"
        out_dir.mkdir()
        (out_dir / "graph.json").write_text('{"nodes":[],"links":[]}', encoding="utf-8")
        return SimpleNamespace(stdout="ok", stderr="", returncode=0)

    graph_path = run_graphify_cli(tmp_path / "corpus", tmp_path, runner=fake_runner)

    assert graph_path == tmp_path / "graphify-out" / "graph.json"


def test_upload_graph_json_to_minio_uses_json_content_type(tmp_path: Path) -> None:
    graph_path = tmp_path / "graph.json"
    graph_path.write_text('{"nodes":[],"links":[]}', encoding="utf-8")
    client = SimpleNamespace(put_object=AsyncMock())

    asyncio.run(
        upload_graph_json_to_minio(
            minio_client=client,
            bucket="documents",
            object_name="graphfy/tenders/42/documents/123/runs/9/graph.json",
            graph_path=graph_path,
        )
    )

    client.put_object.assert_awaited_once()
    _, kwargs = client.put_object.await_args
    assert kwargs["bucket_name"] == "documents"
    assert kwargs["object_name"].endswith("/graph.json")
    assert kwargs["content_type"] == "application/json"


def test_import_graph_json_into_neo4j_reuses_existing_payload_builder(tmp_path: Path) -> None:
    graph_path = tmp_path / "graph.json"
    graph_path.write_text(
        """
        {
          "nodes": [
            {"id": "a", "label": "SLA", "source_file": "source.md", "source_location": "L1"},
            {"id": "b", "label": "Penali", "source_file": "source.md", "source_location": "L2"}
          ],
          "links": [
            {"source": "a", "target": "b", "relation": "impacts", "confidence": "EXTRACTED", "confidence_score": 1.0}
          ]
        }
        """,
        encoding="utf-8",
    )
    graph = SimpleNamespace(upsert_graphify_relation=AsyncMock())

    imported = asyncio.run(
        import_graph_json_into_neo4j(
            graph_path,
            graph=graph,
            tender_id=42,
            document_id=123,
            source_document_ref="capitolato.pdf",
        )
    )

    assert imported == 1
    graph.upsert_graphify_relation.assert_awaited_once()
```

- [ ] **Step 2: Run executor tests to verify failure**

Run:

```bash
cd backend
.venv/bin/python -m pytest -q tests/test_graphfy_document_enrichment.py
```

Expected: fail with `ModuleNotFoundError: No module named 'app.services.graphfy_document_enrichment'`.

- [ ] **Step 3: Create executor helper module**

Create `backend/app/services/graphfy_document_enrichment.py`:

```python
"""Execution helpers for document-scoped Graphfy enrichment."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import subprocess
from io import BytesIO
from pathlib import Path
from typing import Any, Callable

from app.ingestion.pipeline import IngestionPipeline
from app.services.graphify_enrichment import build_graphify_enrichment_payload


class GraphfyExecutionError(RuntimeError):
    """Raised when Graphify execution or artifact handling fails."""


def build_graphfy_object_name(*, tender_id: int, document_id: int, run_id: int) -> str:
    return f"graphfy/tenders/{tender_id}/documents/{document_id}/runs/{run_id}/graph.json"


def _chunk_text(document: Any) -> str:
    chunks = sorted(
        [chunk for chunk in (getattr(document, "chunks", None) or []) if str(chunk.text or "").strip()],
        key=lambda chunk: getattr(chunk, "chunk_index", 0) or 0,
    )
    if not chunks:
        return ""
    parts = [f"# {document.filename}"]
    for chunk in chunks:
        section = str(getattr(chunk, "section_title", "") or "").strip()
        if section:
            parts.append(f"## {section}")
        parts.append(str(chunk.text).strip())
    return "\n\n".join(parts).strip()


def _write_source(path: Path, filename: str, text: str) -> Path:
    source_path = path / "source.md"
    header = f"# {filename}\n\n"
    content = text if text.lstrip().startswith("#") else header + text
    source_path.write_text(content.strip() + "\n", encoding="utf-8")
    return source_path


def prepare_document_corpus(document: Any, corpus_dir: Path) -> Path:
    corpus_dir.mkdir(parents=True, exist_ok=True)
    text = _chunk_text(document)
    if not text.strip():
        raise GraphfyExecutionError(
            "Document has no indexed chunks available for Graphfy enrichment."
        )
    return _write_source(corpus_dir, document.filename, text)


def prepare_document_corpus_from_minio(
    document: Any,
    corpus_dir: Path,
    *,
    minio_client: Any,
    download_dir: Path,
) -> Path:
    if not document.storage_bucket or not document.storage_object_name:
        raise GraphfyExecutionError(
            "Document has no chunks and no source object in MinIO for Graphfy enrichment."
        )
    download_dir.mkdir(parents=True, exist_ok=True)
    suffix = Path(document.filename).suffix
    local_path = download_dir / f"document-{document.id}{suffix}"
    minio_client.fget_object(document.storage_bucket, document.storage_object_name, str(local_path))
    elements = IngestionPipeline(None)._parse_document(str(local_path))
    text = "\n\n".join(str(element.get("text") or "").strip() for element in elements).strip()
    if not text:
        raise GraphfyExecutionError(
            "Document source could not be parsed into text for Graphfy enrichment."
        )
    return _write_source(corpus_dir, document.filename, text)


def run_graphify_cli(
    corpus_dir: Path,
    work_dir: Path,
    *,
    timeout: int = 900,
    runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
) -> Path:
    command = ["graphify", str(corpus_dir), "--no-viz"]
    result = runner(
        command,
        cwd=str(work_dir),
        timeout=timeout,
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        stderr = (result.stderr or "").strip()
        raise GraphfyExecutionError(f"Graphify failed with exit code {result.returncode}: {stderr}")

    candidates = [
        work_dir / "graphify-out" / "graph.json",
        corpus_dir / "graphify-out" / "graph.json",
    ]
    for candidate in candidates:
        if candidate.exists():
            return candidate
    raise GraphfyExecutionError("Graphify completed but graph.json was not created.")


def compute_graph_json_stats(graph_path: Path) -> dict[str, Any]:
    if not graph_path.exists():
        raise GraphfyExecutionError("graph.json was not created.")
    try:
        payload = json.loads(graph_path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise GraphfyExecutionError(f"graph.json is not valid JSON: {exc}") from exc

    nodes = payload.get("nodes")
    links = payload.get("links")
    if not isinstance(nodes, list) or not isinstance(links, list):
        raise GraphfyExecutionError("graph.json must contain list fields named nodes and links.")

    graph_bytes = graph_path.read_bytes()
    return {
        "node_count": len(nodes),
        "edge_count": len(links),
        "sha256": hashlib.sha256(graph_bytes).hexdigest(),
        "size_bytes": len(graph_bytes),
    }


async def upload_graph_json_to_minio(
    *,
    minio_client: Any,
    bucket: str,
    object_name: str,
    graph_path: Path,
) -> None:
    graph_bytes = graph_path.read_bytes()
    data = BytesIO(graph_bytes)
    put_object = minio_client.put_object
    result = put_object(
        bucket_name=bucket,
        object_name=object_name,
        data=data,
        length=len(graph_bytes),
        content_type="application/json",
    )
    if asyncio.iscoroutine(result):
        await result


async def import_graph_json_into_neo4j(
    graph_path: Path,
    *,
    graph: Any,
    tender_id: int,
    document_id: int,
    source_document_ref: str,
) -> int:
    payload = build_graphify_enrichment_payload(
        graph_path,
        tender_id=tender_id,
        document_id=document_id,
        source_document_ref=source_document_ref,
    )
    return await payload.import_into(graph)
```

- [ ] **Step 4: Adjust the upload helper if the MinIO client is synchronous**

The production `minio.Minio.put_object` is synchronous. If the test in Step 3 fails because `assert_awaited_once` is too strict after adding synchronous support, change only the test client to this recorder:

```python
class RecordingMinio:
    def __init__(self) -> None:
        self.calls = []

    def put_object(self, **kwargs):
        self.calls.append(kwargs)


def test_upload_graph_json_to_minio_uses_json_content_type(tmp_path: Path) -> None:
    graph_path = tmp_path / "graph.json"
    graph_path.write_text('{"nodes":[],"links":[]}', encoding="utf-8")
    client = RecordingMinio()

    asyncio.run(
        upload_graph_json_to_minio(
            minio_client=client,
            bucket="documents",
            object_name="graphfy/tenders/42/documents/123/runs/9/graph.json",
            graph_path=graph_path,
        )
    )

    assert len(client.calls) == 1
    assert client.calls[0]["bucket_name"] == "documents"
    assert client.calls[0]["object_name"].endswith("/graph.json")
    assert client.calls[0]["content_type"] == "application/json"
```

- [ ] **Step 5: Run executor tests**

Run:

```bash
cd backend
.venv/bin/python -m pytest -q tests/test_graphfy_document_enrichment.py
```

Expected: all tests in this file pass.

- [ ] **Step 6: Commit Task 3**

Run:

```bash
git add backend/app/services/graphfy_document_enrichment.py backend/tests/test_graphfy_document_enrichment.py
git commit -m "feat: add document graphfy executor helpers"
```

---

### Task 4: Wire Celery Task Execution

**Files:**
- Modify: `backend/app/tasks.py`
- Test: `backend/tests/test_graphfy_document_enrichment.py`

- [ ] **Step 1: Add a failing source-inspection test for task registration**

Append to `backend/tests/test_graphfy_document_enrichment.py`:

```python
import inspect

import app.tasks as tasks


def test_run_graphfy_enrichment_task_is_registered_and_updates_expected_stages() -> None:
    source = inspect.getsource(tasks.run_graphfy_enrichment_task)

    assert "@celery_app.task" in source
    assert "GraphfyEnrichmentStatus.PREPARING_CORPUS" in source
    assert "GraphfyEnrichmentStatus.RUNNING_GRAPHFY" in source
    assert "GraphfyEnrichmentStatus.UPLOADING_MINIO" in source
    assert "GraphfyEnrichmentStatus.IMPORTING_NEO4J" in source
    assert "GraphfyEnrichmentStatus.COMPLETED" in source
    assert "GraphfyEnrichmentStatus.FAILED" in source
    assert "build_graphfy_object_name" in source
    assert "import_graph_json_into_neo4j" in source
```

- [ ] **Step 2: Run task registration test to verify failure**

Run:

```bash
cd backend
.venv/bin/python -m pytest -q tests/test_graphfy_document_enrichment.py::test_run_graphfy_enrichment_task_is_registered_and_updates_expected_stages
```

Expected: fail with `AttributeError: module 'app.tasks' has no attribute 'run_graphfy_enrichment_task'`.

- [ ] **Step 3: Add the Celery task**

In `backend/app/tasks.py`, add this task after `index_document_task`:

```python
@celery_app.task(bind=True, max_retries=0)
def run_graphfy_enrichment_task(self, run_id: int):
    """Generate a document-scoped Graphfy artifact, store it, and import it into Neo4j."""
    import os
    import tempfile

    from minio import Minio
    from sqlalchemy import select
    from sqlalchemy.orm import selectinload

    from app.models import Document, GraphfyEnrichmentRun, GraphfyEnrichmentStatus
    from app.rag.engine import HybridRAGEngine
    from app.services.graphfy_document_enrichment import (
        build_graphfy_object_name,
        compute_graph_json_stats,
        import_graph_json_into_neo4j,
        prepare_document_corpus,
        prepare_document_corpus_from_minio,
        run_graphify_cli,
        upload_graph_json_to_minio,
    )
    from app.services.graphfy_enrichment_runs import mark_run_stage

    async def run():
        async_session = get_async_session()
        async with async_session() as db:
            result = await db.execute(
                select(GraphfyEnrichmentRun)
                .options(
                    selectinload(GraphfyEnrichmentRun.document).selectinload(Document.chunks),
                    selectinload(GraphfyEnrichmentRun.tender),
                )
                .where(GraphfyEnrichmentRun.id == run_id)
            )
            graphfy_run = result.scalar_one_or_none()
            if not graphfy_run:
                logger.error("Graphfy enrichment run not found: run_id=%s", run_id)
                return {"status": "not_found", "run_id": run_id}

            document = graphfy_run.document
            source_document_ref = document.storage_object_name or document.filename
            minio_client = Minio(
                settings.minio_endpoint,
                access_key=settings.minio_access_key,
                secret_key=settings.minio_secret_key,
                secure=settings.minio_secure,
            )

            try:
                with tempfile.TemporaryDirectory(prefix=f"graphfy-run-{run_id}-") as tmp:
                    work_dir = Path(tmp)
                    corpus_dir = work_dir / "corpus"
                    download_dir = work_dir / "download"

                    mark_run_stage(
                        graphfy_run,
                        GraphfyEnrichmentStatus.PREPARING_CORPUS,
                        progress=10,
                        metadata_patch={"source_document_ref": source_document_ref},
                    )
                    await db.commit()

                    try:
                        prepare_document_corpus(document, corpus_dir)
                    except Exception:
                        prepare_document_corpus_from_minio(
                            document,
                            corpus_dir,
                            minio_client=minio_client,
                            download_dir=download_dir,
                        )

                    command = f"graphify {corpus_dir} --no-viz"
                    mark_run_stage(
                        graphfy_run,
                        GraphfyEnrichmentStatus.RUNNING_GRAPHFY,
                        progress=20,
                        metadata_patch={
                            "graphify_command": command,
                            "corpus_file_count": 1,
                        },
                    )
                    await db.commit()

                    graph_path = run_graphify_cli(corpus_dir, work_dir)
                    stats = compute_graph_json_stats(graph_path)

                    object_name = build_graphfy_object_name(
                        tender_id=graphfy_run.tender_id,
                        document_id=graphfy_run.document_id,
                        run_id=graphfy_run.id,
                    )
                    bucket = document.storage_bucket or settings.minio_bucket
                    mark_run_stage(
                        graphfy_run,
                        GraphfyEnrichmentStatus.UPLOADING_MINIO,
                        progress=65,
                        metadata_patch={
                            "node_count": stats["node_count"],
                            "edge_count": stats["edge_count"],
                            "size_bytes": stats["size_bytes"],
                        },
                    )
                    await db.commit()

                    await upload_graph_json_to_minio(
                        minio_client=minio_client,
                        bucket=bucket,
                        object_name=object_name,
                        graph_path=graph_path,
                    )
                    graphfy_run.minio_bucket = bucket
                    graphfy_run.minio_object_name = object_name
                    graphfy_run.graph_json_sha256 = stats["sha256"]
                    await db.commit()

                    mark_run_stage(
                        graphfy_run,
                        GraphfyEnrichmentStatus.IMPORTING_NEO4J,
                        progress=80,
                    )
                    await db.commit()

                    engine = HybridRAGEngine()
                    await engine.initialize()
                    try:
                        imported = await import_graph_json_into_neo4j(
                            graph_path,
                            graph=engine.graph,
                            tender_id=graphfy_run.tender_id,
                            document_id=graphfy_run.document_id,
                            source_document_ref=source_document_ref,
                        )
                    finally:
                        await engine.shutdown()

                    graphfy_run.relations_imported = imported
                    mark_run_stage(
                        graphfy_run,
                        GraphfyEnrichmentStatus.COMPLETED,
                        progress=100,
                        metadata_patch={"duration_ms": 0},
                    )
                    await db.commit()
                    return {
                        "status": "completed",
                        "run_id": run_id,
                        "relations_imported": imported,
                    }
            except Exception as exc:
                mark_run_stage(
                    graphfy_run,
                    GraphfyEnrichmentStatus.FAILED,
                    progress=graphfy_run.progress or 0,
                    error_message=str(exc),
                )
                await db.commit()
                logger.exception("Graphfy enrichment failed: run_id=%s", run_id)
                return {"status": "failed", "run_id": run_id, "error": str(exc)}

    return asyncio.run(run())
```

Add `Path` to the top-level imports in `backend/app/tasks.py`:

```python
from pathlib import Path
```

- [ ] **Step 4: Run task registration test**

Run:

```bash
cd backend
.venv/bin/python -m pytest -q tests/test_graphfy_document_enrichment.py::test_run_graphfy_enrichment_task_is_registered_and_updates_expected_stages
```

Expected: `1 passed`.

- [ ] **Step 5: Run executor test file**

Run:

```bash
cd backend
.venv/bin/python -m pytest -q tests/test_graphfy_document_enrichment.py
```

Expected: all tests in this file pass.

- [ ] **Step 6: Commit Task 4**

Run:

```bash
git add backend/app/tasks.py backend/tests/test_graphfy_document_enrichment.py
git commit -m "feat: run graphfy enrichment in celery"
```

---

### Task 5: Add Backend API Router

**Files:**
- Create: `backend/app/api/graphfy_enrichment.py`
- Modify: `backend/app/main.py`
- Modify: `backend/tests/test_main_route_registration.py`
- Test: `backend/tests/test_graphfy_enrichment_api.py`

- [ ] **Step 1: Write failing API tests**

Create `backend/tests/test_graphfy_enrichment_api.py`:

```python
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from app.api.auth import UserResponse
from app.api import graphfy_enrichment


def admin_user() -> UserResponse:
    return UserResponse(id=1, email="admin@test.local", name="Admin", role="admin")


def editor_user() -> UserResponse:
    return UserResponse(id=2, email="editor@test.local", name="Editor", role="editor")


def test_require_admin_rejects_non_admin() -> None:
    with pytest.raises(HTTPException) as exc:
        graphfy_enrichment._require_admin(editor_user())
    assert exc.value.status_code == 403
    assert exc.value.detail == "Admin access required"


@pytest.mark.asyncio
async def test_list_documents_delegates_to_service(monkeypatch) -> None:
    rows = [
        {
            "document_id": 123,
            "filename": "capitolato.pdf",
            "tender_id": 42,
            "tender_title": "Gara Toscana",
            "ingestion_status": "completed",
            "ingestion_progress": 100,
            "latest_run": None,
            "can_start": True,
            "blocked_reason": None,
        }
    ]
    service = AsyncMock(return_value=rows)
    monkeypatch.setattr(graphfy_enrichment, "list_document_enrichment_rows", service)

    response = await graphfy_enrichment.list_graphfy_enrichment_documents(
        limit=25,
        current_user=admin_user(),
        db=SimpleNamespace(),
    )

    assert response.items[0].document_id == 123
    assert response.feature_enabled in {True, False}
    service.assert_awaited_once()


@pytest.mark.asyncio
async def test_start_run_rejects_disabled_feature(monkeypatch) -> None:
    monkeypatch.setattr(
        graphfy_enrichment.settings,
        "rag_graphify_enrichment_enabled",
        False,
    )

    with pytest.raises(HTTPException) as exc:
        await graphfy_enrichment.start_graphfy_enrichment_run(
            document_id=123,
            current_user=admin_user(),
            db=SimpleNamespace(),
        )

    assert exc.value.status_code == 409
    assert "disabled" in exc.value.detail.casefold()


@pytest.mark.asyncio
async def test_start_run_creates_run_and_dispatches_task(monkeypatch) -> None:
    monkeypatch.setattr(
        graphfy_enrichment.settings,
        "rag_graphify_enrichment_enabled",
        True,
    )
    run = SimpleNamespace(
        id=9,
        document_id=123,
        tender_id=42,
        status="queued",
        stage="queued",
        progress=0.0,
        minio_bucket=None,
        minio_object_name=None,
        graph_json_sha256=None,
        relations_imported=0,
        error_message=None,
        created_at=None,
        started_at=None,
        completed_at=None,
        metadata_json={},
    )
    create_run = AsyncMock(return_value=run)
    dispatched_run_ids = []
    monkeypatch.setattr(graphfy_enrichment, "create_graphfy_enrichment_run", create_run)
    monkeypatch.setattr(
        graphfy_enrichment.run_graphfy_enrichment_task,
        "delay",
        lambda run_id: dispatched_run_ids.append(run_id),
    )

    response = await graphfy_enrichment.start_graphfy_enrichment_run(
        document_id=123,
        current_user=admin_user(),
        db=SimpleNamespace(),
    )

    assert response.id == 9
    assert response.status == "queued"
    create_run.assert_awaited_once()
    assert dispatched_run_ids == [9]
```

- [ ] **Step 2: Add failing main route registration test**

In `backend/tests/test_main_route_registration.py`, add the fake module in `_build_main_test_modules()`:

```python
    fake_graphfy_enrichment = _router_module(
        "/documents",
        "/documents/{document_id}/runs",
        "/runs/{run_id}",
    )
```

Add it to `modules`:

```python
        "app.api.graphfy_enrichment": fake_graphfy_enrichment,
```

Add this test:

```python
    def test_graphfy_enrichment_routes_are_registered(self) -> None:
        with _load_main_module() as (main_module, _):
            app = main_module.create_app()
            paths = {route.path for route in app.routes}

        self.assertIn("/api/graphfy-enrichment/documents", paths)
        self.assertIn("/api/graphfy-enrichment/documents/{document_id}/runs", paths)
        self.assertIn("/api/graphfy-enrichment/runs/{run_id}", paths)
```

- [ ] **Step 3: Run API tests to verify failure**

Run:

```bash
cd backend
.venv/bin/python -m pytest -q tests/test_graphfy_enrichment_api.py tests/test_main_route_registration.py::RouteRegistrationTests::test_graphfy_enrichment_routes_are_registered
```

Expected: fail because `app.api.graphfy_enrichment` is missing or `app.main` does not register the router.

- [ ] **Step 4: Create API router**

Create `backend/app/api/graphfy_enrichment.py`:

```python
"""Admin API for document-scoped Graphfy enrichment."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import UserResponse, get_current_user
from app.config import settings
from app.db.database import get_db
from app.services.graphfy_enrichment_runs import (
    GraphfyRunBlocked,
    build_run_summary,
    create_graphfy_enrichment_run,
    get_graphfy_enrichment_run,
    list_document_enrichment_rows,
)
from app.tasks import run_graphfy_enrichment_task

router = APIRouter()


class GraphfyRunSummary(BaseModel):
    id: int
    document_id: int
    tender_id: int
    status: str
    stage: str
    progress: float
    minio_bucket: str | None = None
    minio_object_name: str | None = None
    graph_json_sha256: str | None = None
    relations_imported: int
    error_message: str | None = None
    created_at: str | None = None
    started_at: str | None = None
    completed_at: str | None = None
    metadata_json: dict[str, Any] = Field(default_factory=dict)


class GraphfyDocumentRow(BaseModel):
    document_id: int
    filename: str
    tender_id: int
    tender_title: str | None = None
    ingestion_status: str
    ingestion_progress: float
    latest_run: GraphfyRunSummary | None = None
    can_start: bool
    blocked_reason: str | None = None


class GraphfyDocumentListResponse(BaseModel):
    feature_enabled: bool
    items: list[GraphfyDocumentRow]


def _require_admin(current_user: UserResponse) -> None:
    if current_user.role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin access required",
        )


@router.get("/documents", response_model=GraphfyDocumentListResponse)
async def list_graphfy_enrichment_documents(
    limit: int = Query(200, ge=1, le=500),
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> GraphfyDocumentListResponse:
    _require_admin(current_user)
    rows = await list_document_enrichment_rows(db, limit=limit)
    return GraphfyDocumentListResponse(
        feature_enabled=settings.rag_graphify_enrichment_enabled,
        items=rows,
    )


@router.post("/documents/{document_id}/runs", response_model=GraphfyRunSummary)
async def start_graphfy_enrichment_run(
    document_id: int,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> GraphfyRunSummary:
    _require_admin(current_user)
    if not settings.rag_graphify_enrichment_enabled:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Graphfy enrichment is disabled by configuration.",
        )
    try:
        run = await create_graphfy_enrichment_run(
            db,
            document_id=document_id,
            created_by=current_user.id,
        )
    except GraphfyRunBlocked as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    run_graphfy_enrichment_task.delay(run.id)
    return GraphfyRunSummary(**build_run_summary(run))


@router.get("/runs/{run_id}", response_model=GraphfyRunSummary)
async def get_graphfy_enrichment_run_status(
    run_id: int,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> GraphfyRunSummary:
    _require_admin(current_user)
    run = await get_graphfy_enrichment_run(db, run_id)
    if run is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Run not found.")
    return GraphfyRunSummary(**build_run_summary(run))
```

- [ ] **Step 5: Register router in app main**

In `backend/app/main.py`, import:

```python
from app.api import graphfy_enrichment
```

Inside `create_app()`, near other API includes, add:

```python
    app.include_router(
        graphfy_enrichment.router,
        prefix="/api/graphfy-enrichment",
        tags=["graphfy-enrichment"],
    )
```

- [ ] **Step 6: Run API and route tests**

Run:

```bash
cd backend
.venv/bin/python -m pytest -q tests/test_graphfy_enrichment_api.py tests/test_main_route_registration.py::RouteRegistrationTests::test_graphfy_enrichment_routes_are_registered
```

Expected: tests pass.

- [ ] **Step 7: Commit Task 5**

Run:

```bash
git add backend/app/api/graphfy_enrichment.py backend/app/main.py backend/tests/test_graphfy_enrichment_api.py backend/tests/test_main_route_registration.py
git commit -m "feat: expose graphfy enrichment API"
```

---

### Task 6: Add Frontend API Client and Route Wiring

**Files:**
- Modify: `frontend/src/api/client.ts`
- Modify: `frontend/src/router/lazyRoutes.tsx`
- Modify: `frontend/src/App.tsx`
- Test: `frontend/src/api/client.test.ts`
- Test: `frontend/src/router/lazyRoutes.test.ts`

- [ ] **Step 1: Add failing API client tests**

In `frontend/src/api/client.test.ts`, add `graphfyEnrichmentApi` to the import list and append:

```typescript
describe('graphfyEnrichmentApi', () => {
    beforeEach(() => {
        storage.clear();
        fetchMock.mockReset();
        keycloakMock.getKeycloakToken.mockReset();
        vi.stubGlobal('fetch', fetchMock);
        vi.stubGlobal('localStorage', localStorageMock);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('lists graphfy enrichment documents', async () => {
        localStorageMock.setItem('token', 'admin-token');
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ feature_enabled: true, items: [] }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            })
        );

        const response = await graphfyEnrichmentApi.listDocuments();

        expect(response.feature_enabled).toBe(true);
        expect(fetchMock).toHaveBeenCalledWith(
            '/api/graphfy-enrichment/documents',
            expect.objectContaining({ method: 'GET' })
        );
    });

    it('starts a graphfy enrichment run for one document', async () => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({
                id: 9,
                document_id: 123,
                tender_id: 42,
                status: 'queued',
                stage: 'queued',
                progress: 0,
                relations_imported: 0,
                metadata_json: {},
            }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            })
        );

        const response = await graphfyEnrichmentApi.startRun(123);

        expect(response.id).toBe(9);
        expect(fetchMock).toHaveBeenCalledWith(
            '/api/graphfy-enrichment/documents/123/runs',
            expect.objectContaining({ method: 'POST' })
        );
    });
});
```

- [ ] **Step 2: Add failing route tests**

In `frontend/src/router/lazyRoutes.test.ts`, add assertions:

```typescript
    it('normalizes graphfy enrichment admin route', () => {
        expect(normalizeRoutePath('/enrich-graphfy')).toBe('/enrich-graphfy');
    });
```

Update the admin likely route expectation:

```typescript
expect(getLikelyRoutePaths('admin')).toEqual([
    '/proposals',
    '/library',
    '/tasks',
    '/observability-kpi',
    '/markov-state-process',
    '/monitor',
    '/planningcoverage',
    '/enrich-graphfy',
]);
```

- [ ] **Step 3: Run frontend client and route tests to verify failure**

Run:

```bash
cd frontend
npm test -- client lazyRoutes
```

Expected: fail because `graphfyEnrichmentApi` and `/enrich-graphfy` route loader are missing.

- [ ] **Step 4: Add client types and API methods**

In `frontend/src/api/client.ts`, add near the ingestion API:

```typescript
export interface GraphfyRunSummary {
    id: number;
    document_id: number;
    tender_id: number;
    status: string;
    stage: string;
    progress: number;
    minio_bucket: string | null;
    minio_object_name: string | null;
    graph_json_sha256: string | null;
    relations_imported: number;
    error_message: string | null;
    created_at: string | null;
    started_at: string | null;
    completed_at: string | null;
    metadata_json: Record<string, unknown>;
}

export interface GraphfyDocumentRow {
    document_id: number;
    filename: string;
    tender_id: number;
    tender_title: string | null;
    ingestion_status: string;
    ingestion_progress: number;
    latest_run: GraphfyRunSummary | null;
    can_start: boolean;
    blocked_reason: string | null;
}

export interface GraphfyDocumentListResponse {
    feature_enabled: boolean;
    items: GraphfyDocumentRow[];
}

export const graphfyEnrichmentApi = {
    listDocuments: async (): Promise<GraphfyDocumentListResponse> => {
        return request<GraphfyDocumentListResponse>('/graphfy-enrichment/documents');
    },
    startRun: async (documentId: number): Promise<GraphfyRunSummary> => {
        return request<GraphfyRunSummary>(
            `/graphfy-enrichment/documents/${documentId}/runs`,
            { method: 'POST' },
        );
    },
    getRun: async (runId: number): Promise<GraphfyRunSummary> => {
        return request<GraphfyRunSummary>(`/graphfy-enrichment/runs/${runId}`);
    },
};
```

- [ ] **Step 5: Add lazy route export**

In `frontend/src/router/lazyRoutes.tsx`, add to `routeLoaders`:

```typescript
    '/enrich-graphfy': loadPage(() => import('../pages/EnrichGraphfy')),
```

Update `getLikelyRoutePaths('admin')` to include `'/enrich-graphfy'`.

Add export:

```typescript
export const EnrichGraphfyPage = lazyPage('/enrich-graphfy');
```

- [ ] **Step 6: Add app nav and route guard**

In `frontend/src/App.tsx`, import `Network` from `lucide-react` and import `EnrichGraphfyPage` from `./router/lazyRoutes`.

Add this nav item near `Ingestion Monitor`:

```typescript
    { path: '/enrich-graphfy', label: 'Graphfy Enrich', icon: Network, adminOnly: true },
```

Add this route near the ingestion route:

```tsx
                                <Route path="/enrich-graphfy" element={user.role === 'admin' ? <EnrichGraphfyPage /> : <Navigate to="/" />} />
```

- [ ] **Step 7: Run frontend client and route tests**

Run:

```bash
cd frontend
npm test -- client lazyRoutes
```

Expected: tests pass.

- [ ] **Step 8: Commit Task 6**

Run:

```bash
git add frontend/src/api/client.ts frontend/src/router/lazyRoutes.tsx frontend/src/App.tsx frontend/src/api/client.test.ts frontend/src/router/lazyRoutes.test.ts
git commit -m "feat: wire graphfy enrichment frontend route"
```

---

### Task 7: Build the `/enrich-graphfy` Page

**Files:**
- Create: `frontend/src/pages/EnrichGraphfy.tsx`
- Test: `frontend/src/pages/EnrichGraphfy.test.tsx`

- [ ] **Step 1: Write failing page tests**

Create `frontend/src/pages/EnrichGraphfy.test.tsx`:

```tsx
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import {
    EnrichGraphfyTable,
    getGraphfyActionState,
    hasActiveGraphfyRun,
} from './EnrichGraphfy';
import type { GraphfyDocumentRow } from '../api/client';

function makeRow(overrides: Partial<GraphfyDocumentRow> = {}): GraphfyDocumentRow {
    return {
        document_id: 123,
        filename: 'capitolato.pdf',
        tender_id: 42,
        tender_title: 'Gara Toscana',
        ingestion_status: 'completed',
        ingestion_progress: 100,
        latest_run: null,
        can_start: true,
        blocked_reason: null,
        ...overrides,
    };
}

describe('EnrichGraphfy helpers', () => {
    it('detects active graphfy runs', () => {
        expect(hasActiveGraphfyRun(makeRow())).toBe(false);
        expect(hasActiveGraphfyRun(makeRow({
            latest_run: {
                id: 9,
                document_id: 123,
                tender_id: 42,
                status: 'importing_neo4j',
                stage: 'importing_neo4j',
                progress: 80,
                minio_bucket: null,
                minio_object_name: null,
                graph_json_sha256: null,
                relations_imported: 0,
                error_message: null,
                created_at: null,
                started_at: null,
                completed_at: null,
                metadata_json: {},
            },
        }))).toBe(true);
    });

    it('disables action for incomplete ingestion with backend reason', () => {
        const state = getGraphfyActionState(makeRow({
            ingestion_status: 'processing',
            can_start: false,
            blocked_reason: 'Normal ingestion must be completed before Graphfy enrichment.',
        }), true);

        expect(state.disabled).toBe(true);
        expect(state.label).toBe('In attesa');
        expect(state.reason).toContain('Normal ingestion must be completed');
    });
});

describe('EnrichGraphfyTable', () => {
    it('renders document rows with tender, progress and action', () => {
        const html = renderToStaticMarkup(
            <EnrichGraphfyTable
                rows={[
                    makeRow({
                        latest_run: {
                            id: 9,
                            document_id: 123,
                            tender_id: 42,
                            status: 'completed',
                            stage: 'completed',
                            progress: 100,
                            minio_bucket: 'documents',
                            minio_object_name: 'graphfy/tenders/42/documents/123/runs/9/graph.json',
                            graph_json_sha256: 'a'.repeat(64),
                            relations_imported: 81,
                            error_message: null,
                            created_at: null,
                            started_at: null,
                            completed_at: null,
                            metadata_json: {},
                        },
                    }),
                ]}
                featureEnabled={true}
                startingDocumentId={null}
                onStart={() => {}}
            />
        );

        expect(html).toContain('capitolato.pdf');
        expect(html).toContain('Gara Toscana');
        expect(html).toContain('completed');
        expect(html).toContain('graph.json');
        expect(html).toContain('81');
    });

    it('shows failed error text', () => {
        const html = renderToStaticMarkup(
            <EnrichGraphfyTable
                rows={[makeRow({
                    can_start: true,
                    latest_run: {
                        id: 10,
                        document_id: 123,
                        tender_id: 42,
                        status: 'failed',
                        stage: 'failed',
                        progress: 20,
                        minio_bucket: null,
                        minio_object_name: null,
                        graph_json_sha256: null,
                        relations_imported: 0,
                        error_message: 'graph.json was not created',
                        created_at: null,
                        started_at: null,
                        completed_at: null,
                        metadata_json: {},
                    },
                })]}
                featureEnabled={true}
                startingDocumentId={null}
                onStart={() => {}}
            />
        );

        expect(html).toContain('graph.json was not created');
    });
});
```

- [ ] **Step 2: Run page tests to verify failure**

Run:

```bash
cd frontend
npm test -- EnrichGraphfy
```

Expected: fail because `frontend/src/pages/EnrichGraphfy.tsx` does not exist.

- [ ] **Step 3: Create the page**

Create `frontend/src/pages/EnrichGraphfy.tsx`:

```tsx
import React, { useEffect, useMemo, useState } from 'react';
import {
    AlertCircle,
    CheckCircle,
    FileJson,
    Loader2,
    Network,
    Play,
    RefreshCw,
    Search,
} from 'lucide-react';

import {
    graphfyEnrichmentApi,
    type GraphfyDocumentListResponse,
    type GraphfyDocumentRow,
} from '../api/client';

const ACTIVE_STATUSES = new Set([
    'queued',
    'preparing_corpus',
    'running_graphfy',
    'uploading_minio',
    'importing_neo4j',
]);

function statusLabel(value: string | null | undefined): string {
    return (value || 'not_started').replace(/_/g, ' ');
}

function statusColor(value: string | null | undefined): string {
    switch (value) {
        case 'completed':
            return '#10b981';
        case 'failed':
            return '#ef4444';
        case 'queued':
        case 'preparing_corpus':
        case 'running_graphfy':
        case 'uploading_minio':
        case 'importing_neo4j':
        case 'processing':
            return '#3b82f6';
        default:
            return '#64748b';
    }
}

export function hasActiveGraphfyRun(row: GraphfyDocumentRow): boolean {
    return Boolean(row.latest_run && ACTIVE_STATUSES.has(row.latest_run.status));
}

export function getGraphfyActionState(row: GraphfyDocumentRow, featureEnabled: boolean) {
    if (!featureEnabled) {
        return {
            disabled: true,
            label: 'Disabilitato',
            reason: 'Graphfy enrichment is disabled by configuration.',
        };
    }
    if (hasActiveGraphfyRun(row)) {
        return {
            disabled: true,
            label: `${Math.round(row.latest_run?.progress || 0)}%`,
            reason: statusLabel(row.latest_run?.stage),
        };
    }
    if (row.ingestion_status !== 'completed') {
        return {
            disabled: true,
            label: 'In attesa',
            reason: row.blocked_reason || 'Normal ingestion must be completed before Graphfy enrichment.',
        };
    }
    if (!row.can_start) {
        return {
            disabled: true,
            label: 'Bloccato',
            reason: row.blocked_reason || 'Graphfy enrichment cannot be started.',
        };
    }
    return {
        disabled: false,
        label: 'Avvia enrich',
        reason: null,
    };
}

function StatusChip({ value }: { value: string | null | undefined }) {
    return (
        <span
            style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                color: statusColor(value),
                fontWeight: 600,
                fontSize: '0.85rem',
                textTransform: 'capitalize',
            }}
        >
            {value === 'completed' ? <CheckCircle size={14} /> : null}
            {value === 'failed' ? <AlertCircle size={14} /> : null}
            {statusLabel(value)}
        </span>
    );
}

function ProgressBar({ progress }: { progress: number }) {
    const clamped = Math.max(0, Math.min(100, progress || 0));
    return (
        <div style={{ minWidth: 140 }}>
            <div style={{ height: 6, borderRadius: 3, background: 'var(--surface-muted)', overflow: 'hidden' }}>
                <div style={{ width: `${clamped}%`, height: '100%', background: '#3b82f6' }} />
            </div>
            <div style={{ marginTop: 4, fontSize: '0.75rem', color: 'var(--text-muted)' }}>{Math.round(clamped)}%</div>
        </div>
    );
}

export function EnrichGraphfyTable({
    rows,
    featureEnabled,
    startingDocumentId,
    onStart,
}: {
    rows: GraphfyDocumentRow[];
    featureEnabled: boolean;
    startingDocumentId: number | null;
    onStart: (documentId: number) => void;
}) {
    return (
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
            <table className="table" style={{ width: '100%' }}>
                <thead>
                    <tr>
                        <th style={{ padding: '1rem' }}>Documento</th>
                        <th>Tender</th>
                        <th>Ingestion</th>
                        <th>Graphfy enrich</th>
                        <th>Ultimo JSON</th>
                        <th>Relazioni Neo4j</th>
                        <th style={{ textAlign: 'right', paddingRight: '1rem' }}>Azione</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.length === 0 ? (
                        <tr>
                            <td colSpan={7} style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-muted)' }}>
                                Nessun documento disponibile.
                            </td>
                        </tr>
                    ) : rows.map((row) => {
                        const action = getGraphfyActionState(row, featureEnabled);
                        const run = row.latest_run;
                        return (
                            <tr key={row.document_id}>
                                <td style={{ padding: '1rem', fontWeight: 600 }}>{row.filename}</td>
                                <td>{row.tender_title || `Tender #${row.tender_id}`}</td>
                                <td>
                                    <StatusChip value={row.ingestion_status} />
                                    <ProgressBar progress={row.ingestion_progress} />
                                </td>
                                <td>
                                    <StatusChip value={run?.status || 'not_started'} />
                                    {run && hasActiveGraphfyRun(row) ? <ProgressBar progress={run.progress} /> : null}
                                    {run?.error_message ? (
                                        <div style={{ marginTop: 4, color: '#ef4444', fontSize: '0.8rem' }}>{run.error_message}</div>
                                    ) : null}
                                </td>
                                <td style={{ maxWidth: 260, color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                                    {run?.minio_object_name ? (
                                        <span title={run.minio_object_name}>
                                            <FileJson size={14} style={{ verticalAlign: 'text-bottom', marginRight: 4 }} />
                                            graph.json
                                        </span>
                                    ) : '-'}
                                </td>
                                <td>{run?.relations_imported ?? '-'}</td>
                                <td style={{ textAlign: 'right', paddingRight: '1rem' }}>
                                    <button
                                        className={`btn btn-sm ${action.disabled ? 'btn-secondary' : 'btn-primary'}`}
                                        disabled={action.disabled || startingDocumentId === row.document_id}
                                        title={action.reason || undefined}
                                        onClick={() => onStart(row.document_id)}
                                    >
                                        {startingDocumentId === row.document_id ? <Loader2 size={16} className="spin" /> : <Play size={16} />}
                                        {action.label}
                                    </button>
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}

export default function EnrichGraphfy() {
    const [data, setData] = useState<GraphfyDocumentListResponse>({ feature_enabled: false, items: [] });
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [query, setQuery] = useState('');
    const [startingDocumentId, setStartingDocumentId] = useState<number | null>(null);

    const loadData = async (isRefresh = false) => {
        try {
            setError(null);
            if (isRefresh) setRefreshing(true);
            else setLoading(true);
            setData(await graphfyEnrichmentApi.listDocuments());
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Unable to load Graphfy enrichment rows.');
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    };

    useEffect(() => {
        void loadData();
    }, []);

    const hasActiveRun = data.items.some(hasActiveGraphfyRun);
    useEffect(() => {
        if (!hasActiveRun) return undefined;
        const interval = window.setInterval(() => {
            void loadData(true);
        }, 2500);
        return () => window.clearInterval(interval);
    }, [hasActiveRun]);

    const filteredRows = useMemo(() => {
        const needle = query.trim().toLowerCase();
        if (!needle) return data.items;
        return data.items.filter((row) =>
            row.filename.toLowerCase().includes(needle)
            || (row.tender_title || '').toLowerCase().includes(needle)
        );
    }, [data.items, query]);

    const startRun = async (documentId: number) => {
        try {
            setStartingDocumentId(documentId);
            setError(null);
            await graphfyEnrichmentApi.startRun(documentId);
            await loadData(true);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Unable to start Graphfy enrichment.');
        } finally {
            setStartingDocumentId(null);
        }
    };

    return (
        <div className="animate-in" style={{ paddingBottom: '2rem' }}>
            <div className="page-header">
                <div>
                    <h1 className="page-title">Graphfy Enrich</h1>
                    <p className="page-subtitle">Arricchimento puntuale dei documenti gia ingestiti.</p>
                </div>
                <button className="btn btn-secondary" onClick={() => loadData(true)} disabled={refreshing}>
                    <RefreshCw size={18} className={refreshing ? 'spin' : ''} />
                    Refresh
                </button>
            </div>

            {!data.feature_enabled ? (
                <div className="card" style={{ marginBottom: '1rem', color: '#f59e0b', display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
                    <Network size={18} />
                    Graphfy enrichment is disabled by configuration.
                </div>
            ) : null}

            {error ? (
                <div className="card" style={{ marginBottom: '1rem', color: '#ef4444', display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
                    <AlertCircle size={18} />
                    {error}
                </div>
            ) : null}

            <div className="card" style={{ marginBottom: '1rem', display: 'flex', gap: '1rem', alignItems: 'center' }}>
                <div style={{ position: 'relative', flex: 1 }}>
                    <Search size={18} style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                    <input
                        className="input"
                        style={{ width: '100%', paddingLeft: '2.5rem' }}
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder="Filtra per documento o tender..."
                    />
                </div>
            </div>

            {loading ? (
                <div className="card" style={{ minHeight: 220, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
                    <Loader2 className="spin" />
                </div>
            ) : (
                <EnrichGraphfyTable
                    rows={filteredRows}
                    featureEnabled={data.feature_enabled}
                    startingDocumentId={startingDocumentId}
                    onStart={startRun}
                />
            )}
        </div>
    );
}
```

- [ ] **Step 4: Run page tests**

Run:

```bash
cd frontend
npm test -- EnrichGraphfy
```

Expected: tests pass.

- [ ] **Step 5: Commit Task 7**

Run:

```bash
git add frontend/src/pages/EnrichGraphfy.tsx frontend/src/pages/EnrichGraphfy.test.tsx
git commit -m "feat: add graphfy enrichment page"
```

---

### Task 8: Full Verification, Graph Update, and Final Commit Check

**Files:**
- No new feature files.
- Update generated graph artifacts through `graphify update .`.

- [ ] **Step 1: Run targeted backend tests**

Run:

```bash
cd backend
.venv/bin/python -m pytest -q \
  tests/test_graphfy_enrichment_runs.py \
  tests/test_graphfy_document_enrichment.py \
  tests/test_graphfy_enrichment_api.py \
  tests/test_graphify_enrichment.py \
  tests/test_graphify_neo4j_import.py \
  tests/test_main_route_registration.py
```

Expected: all selected tests pass.

- [ ] **Step 2: Run backend lint**

Run:

```bash
cd backend
.venv/bin/python -m ruff check app tests/test_graphfy_enrichment_runs.py tests/test_graphfy_document_enrichment.py tests/test_graphfy_enrichment_api.py tests/test_main_route_registration.py
```

Expected: `All checks passed!`

- [ ] **Step 3: Run targeted frontend tests**

Run:

```bash
cd frontend
npm test -- client lazyRoutes EnrichGraphfy
```

Expected: client, route, and page tests pass.

- [ ] **Step 4: Build frontend**

Run:

```bash
cd frontend
npm run build
```

Expected: Vite production build completes successfully.

- [ ] **Step 5: Update Graphify project graph**

Run from repository root:

```bash
graphify update .
```

Expected: Graphify completes incremental update and refreshes `graphify-out/`.

- [ ] **Step 6: Inspect final diff**

Run:

```bash
git status --short
git diff --stat HEAD
```

Expected:
- Only intended feature files and Graphify output are present.
- Pre-existing dirty files `.gitignore` and `backend/app/ingestion/__pycache__/__init__.cpython-311.pyc` are not reverted.

- [ ] **Step 7: Final feature commit if any verification changes remain**

If Step 5 changed `graphify-out/` or Step 6 shows intended uncommitted edits, run:

```bash
git add backend frontend graphify-out
git commit -m "chore: update graph after graphfy enrichment feature"
```

Expected: commit succeeds or Git reports there is nothing to commit.

---

## Self-Review Checklist

- Spec coverage:
  - `/enrich-graphfy` admin page: Task 6 and Task 7.
  - One row per ingested document with tender: Task 5 and Task 7.
  - Independent ingestion and Graphfy statuses: Task 5 and Task 7.
  - Per-row `Avvia enrich`: Task 7.
  - Document-specific Graphfy JSON generation: Task 3 and Task 4.
  - MinIO upload and durable run link: Task 1, Task 3, Task 4.
  - Neo4j import after upload: Task 3 and Task 4.
  - Progress polling: Task 7.
  - Feature flag behavior: Task 2, Task 5, Task 7.
  - Admin-only behavior: Task 5 and Task 6.
- Placeholder scan:
  - No unresolved placeholder markers remain.
  - Each code-changing task includes code or exact edit snippets.
- Type consistency:
  - Backend status strings use the same values in the enum, API, and frontend active-status set.
  - API response fields match frontend TypeScript interfaces.
  - MinIO object path matches the approved spec.
