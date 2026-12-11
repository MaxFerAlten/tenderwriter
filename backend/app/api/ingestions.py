"""
TenderWriter — Ingestions Monitor API
"""

import logging
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi import status as http_status
from pydantic import BaseModel
from sqlalchemy import String, desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import UserResponse, get_current_user
from app.api.tenders import check_tender_access
from app.db.database import get_db
from app.ingestion.observability import (
    extract_ingestion_observability,
    update_ingestion_observability,
)
from app.models import Document, IngestionStatus, Tender

router = APIRouter()
logger = logging.getLogger(__name__)

SAFE_FAILURE_MESSAGE = (
    "Ingestion non riuscita. Riprova; se il problema persiste, contatta un amministratore."
)


class IngestionMonitorRecord(BaseModel):
    id: int
    filename: str
    status: str
    progress: float
    error_message: str | None = None
    created_at: datetime
    tender_id: int | None = None
    tender_title: str | None = None
    uploaded_by: int | None = None
    metadata_json: dict[str, Any] | None = None
    current_stage: str | None = None
    current_stage_label: str | None = None
    current_stage_status: str | None = None
    current_stage_detail: str | None = None

    model_config = {"from_attributes": True}


class IngestionStats(BaseModel):
    total: int
    processing: int
    completed: int
    failed: int
    success_rate: float


class RetryIngestionResponse(BaseModel):
    document_id: int
    task_id: str
    status: str
    message: str


def _safe_monitor_metadata(metadata_json: Any) -> dict[str, Any]:
    metadata = dict(metadata_json) if isinstance(metadata_json, dict) else {}
    observability = metadata.get("ingestion_observability")
    if not isinstance(observability, dict):
        return metadata

    safe_observability = dict(observability)
    safe_observability.pop("error_message", None)
    failure = safe_observability.get("failure")
    if isinstance(failure, dict):
        safe_failure = dict(failure)
        safe_failure.pop("message", None)
        safe_observability["failure"] = safe_failure
    stages = safe_observability.get("stages")
    if isinstance(stages, dict):
        safe_stages = {}
        for stage_name, raw_stage in stages.items():
            if isinstance(raw_stage, dict):
                safe_stage = dict(raw_stage)
                safe_stage.pop("error_message", None)
                safe_stages[stage_name] = safe_stage
            else:
                safe_stages[stage_name] = raw_stage
        safe_observability["stages"] = safe_stages
    metadata["ingestion_observability"] = safe_observability
    return metadata


@router.get("", response_model=list[IngestionMonitorRecord])
async def list_ingestions(
    status: str | None = Query(None),
    limit: int = Query(50, ge=1, le=200),
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """List most recent document ingestions across all tenders."""
    query = (
        select(Document, Tender.title.label("tender_title"))
        .outerjoin(Tender, Document.tender_id == Tender.id)
        .order_by(desc(Document.created_at))
        .limit(limit)
    )

    if status:
        # Map frontend lowercase status back to uppercase for DB if DB uses uppercase
        query = query.where(
            func.upper(func.cast(Document.ingestion_status, String)) == status.upper()
        )

    result = await db.execute(query)
    records = []
    for doc, tender_title in result:
        metadata_json = _safe_monitor_metadata(doc.metadata_json)
        observability = extract_ingestion_observability(metadata_json)
        status_value = (
            doc.ingestion_status.value
            if hasattr(doc.ingestion_status, "value")
            else str(doc.ingestion_status).lower()
        )
        records.append(
            IngestionMonitorRecord(
                id=doc.id,
                filename=doc.filename,
                status=status_value,
                progress=doc.ingestion_progress or 0.0,
                error_message=(
                    SAFE_FAILURE_MESSAGE
                    if (
                        doc.error_message
                        or status_value == IngestionStatus.FAILED.value
                        or observability.get("current_stage_status") == "failed"
                    )
                    else None
                ),
                created_at=doc.created_at,
                tender_id=doc.tender_id,
                tender_title=tender_title,
                uploaded_by=doc.uploaded_by,
                metadata_json=metadata_json,
                current_stage=observability.get("current_stage"),
                current_stage_label=observability.get("current_stage_label"),
                current_stage_status=observability.get("current_stage_status"),
                current_stage_detail=observability.get("current_stage_detail"),
            )
        )

    return records


@router.post(
    "/{document_id}/retry",
    response_model=RetryIngestionResponse,
    status_code=http_status.HTTP_202_ACCEPTED,
)
async def retry_failed_ingestion(
    document_id: int,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Requeue a failed stored document after checking its access scope."""
    result = await db.execute(
        select(Document).where(Document.id == document_id).with_for_update()
    )
    document = result.scalar_one_or_none()
    if document is None:
        raise HTTPException(status_code=404, detail="Document not found")

    if document.tender_id is not None:
        await check_tender_access(document.tender_id, current_user, db)
    elif current_user.role != "admin" and document.uploaded_by != current_user.id:
        raise HTTPException(status_code=404, detail="Document not found")

    if document.ingestion_status != IngestionStatus.FAILED:
        raise HTTPException(
            status_code=409,
            detail="Only failed ingestions can be retried.",
        )
    if not document.storage_bucket or not document.storage_object_name:
        raise HTTPException(
            status_code=409,
            detail="This document does not have a stored source file to retry.",
        )

    document.ingestion_status = IngestionStatus.PENDING
    document.ingestion_progress = 0.0
    document.error_message = None
    document.ingestion_started_at = None
    document.ingestion_completed_at = None
    clean_metadata = dict(document.metadata_json or {})
    clean_metadata.pop("ingestion_observability", None)
    document.metadata_json = update_ingestion_observability(
        clean_metadata,
        stage="download",
        status="started",
        detail="Retry queued; waiting for a worker.",
    )

    try:
        from app.tasks import index_document_task

        task = index_document_task.delay(document.id)
    except Exception as exc:
        await db.rollback()
        logger.warning(
            "Failed to enqueue document ingestion retry",
            extra={"document_id": document_id},
        )
        raise HTTPException(
            status_code=503,
            detail="Unable to queue the retry. Please try again later.",
        ) from exc

    document.ingestion_job_id = task.id
    await db.commit()

    return RetryIngestionResponse(
        document_id=document.id,
        task_id=task.id,
        status="queued",
        message="Ingestion retry queued.",
    )


@router.get("/stats", response_model=IngestionStats)
async def get_ingestion_stats(
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Aggregate statistics for document ingestions."""
    # This could be highly optimized with a single group-by query
    query = select(Document.ingestion_status, func.count(Document.id)).group_by(
        Document.ingestion_status
    )
    result = await db.execute(query)

    counts = {s.value: 0 for s in IngestionStatus}
    total = 0
    for status, count in result:
        status_key = status.value if hasattr(status, "value") else str(status).lower()
        if status_key in counts:
            counts[status_key] += count
        else:
            counts[status_key] = count
        total += count

    success_rate = (counts["completed"] / total * 100) if total > 0 else 0.0

    return IngestionStats(
        total=total,
        processing=counts["processing"],
        completed=counts["completed"],
        failed=counts["failed"],
        success_rate=round(success_rate, 1),
    )
