"""Lifecycle helpers for offline Graphfy enrichment runs."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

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

TERMINAL_GRAPHFY_STATUSES = {
    GraphfyEnrichmentStatus.COMPLETED,
    GraphfyEnrichmentStatus.FAILED,
    GraphfyEnrichmentStatus.CANCELLED,
}


class GraphfyRunBlocked(RuntimeError):  # noqa: N818 - exported name required by API contract.
    """Raised when a document is not eligible to start Graphfy enrichment."""


def _feature_enabled() -> bool:
    from app.config import settings

    return settings.rag_graphify_enrichment_enabled


def _enum_value(value: Any) -> Any:
    return value.value if hasattr(value, "value") else value


def _datetime_iso(value: Any) -> str | None:
    return value.isoformat() if value is not None else None


def _coerce_status(status: GraphfyEnrichmentStatus | str) -> GraphfyEnrichmentStatus:
    return GraphfyEnrichmentStatus(status)


def _source_document_ref(document: Document) -> str | None:
    for value in (
        document.storage_object_name,
        document.file_url,
        document.filename,
    ):
        if value:
            return str(value)
    return None


def can_start_graphfy_run(
    document: Document,
    *,
    latest_run: GraphfyEnrichmentRun | None,
    feature_enabled: bool,
) -> tuple[bool, str | None]:
    """Return whether a document can start a Graphfy enrichment run."""

    if not feature_enabled:
        return False, "Graphfy enrichment is disabled by configuration."

    if not document.tender_id:
        return False, "Document must be linked to a tender before Graphfy enrichment."

    if document.ingestion_status != IngestionStatus.COMPLETED:
        return False, "Normal ingestion must be completed before Graphfy enrichment."

    if latest_run and _coerce_status(latest_run.status) in ACTIVE_GRAPHFY_STATUSES:
        return False, "A Graphfy enrichment run is already active for this document."

    return True, None


def mark_run_stage(
    run: GraphfyEnrichmentRun,
    status: GraphfyEnrichmentStatus | str,
    *,
    progress: float,
    metadata_patch: dict[str, Any] | None = None,
    error_message: str | None = None,
) -> None:
    """Move a run to a lifecycle stage and update progress metadata."""

    graphfy_status = _coerce_status(status)
    now = datetime.now(timezone.utc)

    run.status = graphfy_status
    run.stage = graphfy_status.value
    run.progress = float(progress)
    run.error_message = error_message

    if graphfy_status != GraphfyEnrichmentStatus.QUEUED and run.started_at is None:
        run.started_at = now

    if graphfy_status in TERMINAL_GRAPHFY_STATUSES:
        run.completed_at = now

    if metadata_patch:
        metadata = dict(run.metadata_json or {})
        metadata.update(metadata_patch)
        run.metadata_json = metadata


def build_run_summary(run: GraphfyEnrichmentRun | None) -> dict[str, Any] | None:
    """Serialize a Graphfy enrichment run for API responses."""

    if run is None:
        return None

    return {
        "id": run.id,
        "document_id": run.document_id,
        "tender_id": run.tender_id,
        "status": _enum_value(run.status),
        "stage": run.stage,
        "progress": run.progress,
        "minio_bucket": run.minio_bucket,
        "minio_object_name": run.minio_object_name,
        "graph_json_sha256": run.graph_json_sha256,
        "relations_imported": run.relations_imported,
        "error_message": run.error_message,
        "created_at": _datetime_iso(run.created_at),
        "started_at": _datetime_iso(run.started_at),
        "completed_at": _datetime_iso(run.completed_at),
        "metadata_json": dict(run.metadata_json or {}),
    }


def build_document_row(
    document: Document,
    tender_title: str | None,
    latest_run: GraphfyEnrichmentRun | None,
    *,
    feature_enabled: bool | None = None,
) -> dict[str, Any]:
    """Serialize a document row with Graphfy start eligibility."""

    enabled = _feature_enabled() if feature_enabled is None else bool(feature_enabled)
    can_start, blocked_reason = can_start_graphfy_run(
        document,
        latest_run=latest_run,
        feature_enabled=enabled,
    )
    return {
        "document_id": document.id,
        "filename": document.filename,
        "tender_id": document.tender_id,
        "tender_title": tender_title,
        "ingestion_status": _enum_value(document.ingestion_status),
        "ingestion_progress": document.ingestion_progress,
        "latest_run": build_run_summary(latest_run),
        "can_start": can_start,
        "blocked_reason": blocked_reason,
    }


async def get_latest_run_for_document(
    db: AsyncSession,
    document_id: int,
) -> GraphfyEnrichmentRun | None:
    """Load the newest Graphfy enrichment run for a document."""

    result = await db.execute(
        select(GraphfyEnrichmentRun)
        .where(GraphfyEnrichmentRun.document_id == document_id)
        .order_by(GraphfyEnrichmentRun.created_at.desc(), GraphfyEnrichmentRun.id.desc())
        .limit(1)
    )
    return result.scalar_one_or_none()


async def get_latest_runs_for_documents(
    db: AsyncSession,
    document_ids: Sequence[int],
) -> dict[int, GraphfyEnrichmentRun]:
    """Load the newest Graphfy enrichment run for each document."""

    if not document_ids:
        return {}

    ranked_run_ids = (
        select(
            GraphfyEnrichmentRun.id.label("run_id"),
            GraphfyEnrichmentRun.document_id.label("document_id"),
            func.row_number()
            .over(
                partition_by=GraphfyEnrichmentRun.document_id,
                order_by=(
                    GraphfyEnrichmentRun.created_at.desc(),
                    GraphfyEnrichmentRun.id.desc(),
                ),
            )
            .label("run_rank"),
        )
        .where(GraphfyEnrichmentRun.document_id.in_(document_ids))
        .subquery()
    )

    result = await db.execute(
        select(GraphfyEnrichmentRun)
        .join(ranked_run_ids, GraphfyEnrichmentRun.id == ranked_run_ids.c.run_id)
        .where(ranked_run_ids.c.run_rank == 1)
    )
    return {run.document_id: run for run in result.scalars().all()}


async def list_document_enrichment_rows(
    db: AsyncSession,
    *,
    limit: int = 200,
    feature_enabled: bool | None = None,
) -> list[dict[str, Any]]:
    """List document enrichment rows ordered by newest document first."""

    result = await db.execute(
        select(Document, Tender.title)
        .outerjoin(Tender, Document.tender_id == Tender.id)
        .order_by(Document.created_at.desc(), Document.id.desc())
        .limit(limit)
    )

    document_rows = result.all()
    latest_by_document = await get_latest_runs_for_documents(
        db,
        [document.id for document, _tender_title in document_rows],
    )

    return [
        build_document_row(
            document,
            tender_title,
            latest_by_document.get(document.id),
            feature_enabled=feature_enabled,
        )
        for document, tender_title in document_rows
    ]


async def create_graphfy_enrichment_run(
    db: AsyncSession,
    *,
    document_id: int,
    created_by: int | None,
    feature_enabled: bool | None = None,
) -> GraphfyEnrichmentRun:
    """Create a queued Graphfy enrichment run for an eligible document."""

    result = await db.execute(
        select(Document)
        .where(Document.id == document_id)
        .with_for_update()
    )
    document = result.scalar_one_or_none()
    if document is None:
        raise GraphfyRunBlocked("Document not found.")

    latest_run = await get_latest_run_for_document(db, document.id)
    enabled = _feature_enabled() if feature_enabled is None else bool(feature_enabled)
    can_start, blocked_reason = can_start_graphfy_run(
        document,
        latest_run=latest_run,
        feature_enabled=enabled,
    )
    if not can_start:
        raise GraphfyRunBlocked(blocked_reason or "Graphfy enrichment run cannot be started.")

    run = GraphfyEnrichmentRun(
        document_id=document.id,
        tender_id=document.tender_id,
        status=GraphfyEnrichmentStatus.QUEUED,
        stage=GraphfyEnrichmentStatus.QUEUED.value,
        progress=0.0,
        created_by=created_by,
        metadata_json={"source_document_ref": _source_document_ref(document)},
    )
    db.add(run)
    await db.commit()
    await db.refresh(run)
    return run


async def get_graphfy_enrichment_run(
    db: AsyncSession,
    run_id: int,
) -> GraphfyEnrichmentRun | None:
    """Load a Graphfy enrichment run by id."""

    result = await db.execute(
        select(GraphfyEnrichmentRun).where(GraphfyEnrichmentRun.id == run_id)
    )
    return result.scalar_one_or_none()
