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
