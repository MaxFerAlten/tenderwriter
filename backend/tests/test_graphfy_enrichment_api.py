from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from app.api import graphfy_enrichment
from app.api.auth import UserResponse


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
