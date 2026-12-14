"""Admin API for document-scoped Graphfy enrichment."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import UserResponse, get_current_user
from app.config import settings
from app.db.database import get_db
from app.models import AppSettings
from app.services.graphfy_enrichment_runs import (
    GraphfyRunBlocked,
    build_run_summary,
    create_graphfy_enrichment_run,
    get_graphfy_enrichment_run,
    list_document_enrichment_rows,
)
from app.tasks import run_graphfy_enrichment_task

router = APIRouter()

GRAPHFY_FEATURE_SETTINGS_KEY = "graphfy_enrichment_enabled"


class GraphfyFeaturePayload(BaseModel):
    enabled: bool


async def _resolve_feature_enabled(db: AsyncSession) -> bool:
    """Runtime AppSettings override wins over the environment default."""

    result = await db.execute(select(AppSettings).limit(1))
    row = result.scalar_one_or_none()
    if row and isinstance(row.data, dict):
        value = row.data.get(GRAPHFY_FEATURE_SETTINGS_KEY)
        if isinstance(value, bool):
            return value
    return settings.rag_graphify_enrichment_enabled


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
    enabled = await _resolve_feature_enabled(db)
    rows = await list_document_enrichment_rows(db, limit=limit, feature_enabled=enabled)
    return GraphfyDocumentListResponse(
        feature_enabled=enabled,
        items=rows,
    )


@router.post("/feature")
async def update_graphfy_feature(
    payload: GraphfyFeaturePayload,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Toggle the Graphfy enrichment feature at runtime (admin only)."""
    _require_admin(current_user)

    result = await db.execute(select(AppSettings).limit(1))
    row = result.scalar_one_or_none()
    if not row:
        row = AppSettings(data={})
        db.add(row)
    if not isinstance(row.data, dict):
        row.data = {}
    data = dict(row.data)
    data[GRAPHFY_FEATURE_SETTINGS_KEY] = bool(payload.enabled)
    row.data = data
    await db.commit()

    return {"enabled": bool(payload.enabled)}


@router.post("/documents/{document_id}/runs", response_model=GraphfyRunSummary)
async def start_graphfy_enrichment_run(
    document_id: int,
    current_user: UserResponse = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> GraphfyRunSummary:
    _require_admin(current_user)
    enabled = await _resolve_feature_enabled(db)
    if not enabled:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Graphfy enrichment is disabled by configuration.",
        )

    try:
        run = await create_graphfy_enrichment_run(
            db,
            document_id=document_id,
            created_by=current_user.id,
            feature_enabled=enabled,
        )
    except GraphfyRunBlocked as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc

    # Publish-time limits win over the global celery defaults: Strata
    # extraction of large documents needs more than the 3000s soft cap.
    graphfy_soft_limit = settings.rag_graphify_cli_timeout_s + 300
    run_graphfy_enrichment_task.apply_async(
        args=[run.id],
        soft_time_limit=graphfy_soft_limit,
        time_limit=graphfy_soft_limit + 300,
    )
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
