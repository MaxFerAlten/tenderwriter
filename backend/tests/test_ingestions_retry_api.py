from __future__ import annotations

import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from app.api.auth import get_current_user
from app.api.ingestions import (
    SAFE_FAILURE_MESSAGE,
    _safe_monitor_metadata,
    get_db,
    retry_failed_ingestion,
    router,
)
from app.models import IngestionStatus


class _FakeResult:
    def __init__(self, value):
        self.value = value

    def scalar_one_or_none(self):
        return self.value


class _FakeDb:
    def __init__(self, document):
        self.document = document
        self.execute = AsyncMock(return_value=_FakeResult(document))
        self.commit = AsyncMock()
        self.rollback = AsyncMock()


def _document(**overrides):
    values = {
        "id": 37,
        "ingestion_status": IngestionStatus.FAILED,
        "ingestion_progress": 45.0,
        "error_message": "Traceback contains /secrets/token",
        "ingestion_started_at": datetime.now(timezone.utc),
        "ingestion_completed_at": datetime.now(timezone.utc),
        "metadata_json": {
            "custom": "keep",
            "ingestion_observability": {
                "current_stage": "parse",
                "current_stage_status": "failed",
                "failure": {"stage": "parse", "message": "database password"},
                "stages": {
                    "parse": {
                        "status": "failed",
                        "error_message": "private traceback",
                    }
                },
            },
        },
        "storage_bucket": "tenderwriter",
        "storage_object_name": "tenders/37/source.pdf",
        "tender_id": None,
        "uploaded_by": 5,
        "ingestion_job_id": "old-job",
    }
    values.update(overrides)
    return SimpleNamespace(**values)


class IngestionRetryApiTests(unittest.IsolatedAsyncioTestCase):
    async def test_retry_queues_only_failed_owned_documents_and_resets_state(self) -> None:
        document = _document()
        db = _FakeDb(document)
        task = SimpleNamespace(id="new-task")
        task_api = SimpleNamespace(delay=Mock(return_value=task))
        user = SimpleNamespace(id=5, role="editor")

        with patch.dict(
            "sys.modules",
            {"app.tasks": SimpleNamespace(index_document_task=task_api)},
        ):
            response = await retry_failed_ingestion(
                document_id=document.id,
                current_user=user,
                db=db,
            )

        self.assertEqual(response.status, "queued")
        self.assertEqual(response.task_id, "new-task")
        task_api.delay.assert_called_once_with(document.id)
        self.assertEqual(document.ingestion_status, IngestionStatus.PENDING)
        self.assertEqual(document.ingestion_progress, 0)
        self.assertIsNone(document.error_message)
        self.assertIsNone(document.ingestion_started_at)
        self.assertIsNone(document.ingestion_completed_at)
        self.assertEqual(document.ingestion_job_id, "new-task")
        self.assertEqual(document.metadata_json["custom"], "keep")
        self.assertNotIn("failure", document.metadata_json["ingestion_observability"])
        db.commit.assert_awaited_once()

        with self.assertRaises(HTTPException) as duplicate:
            await retry_failed_ingestion(
                document_id=document.id,
                current_user=user,
                db=db,
            )
        self.assertEqual(duplicate.exception.status_code, 409)
        task_api.delay.assert_called_once_with(document.id)

    async def test_retry_rejects_non_failed_and_documents_without_source(self) -> None:
        user = SimpleNamespace(id=5, role="editor")
        task_api = SimpleNamespace(delay=Mock())
        with patch.dict("sys.modules", {"app.tasks": SimpleNamespace(index_document_task=task_api)}):
            for document, expected_status in [
                (_document(ingestion_status=IngestionStatus.PROCESSING), 409),
                (_document(storage_object_name=None), 409),
            ]:
                with self.subTest(expected_status=expected_status):
                    with self.assertRaises(HTTPException) as raised:
                        await retry_failed_ingestion(
                            document_id=document.id,
                            current_user=user,
                            db=_FakeDb(document),
                        )
                    self.assertEqual(raised.exception.status_code, expected_status)
            task_api.delay.assert_not_called()

    async def test_retry_requires_tender_access_or_document_ownership(self) -> None:
        document = _document(tender_id=91)
        with patch(
            "app.api.ingestions.check_tender_access",
            new=AsyncMock(side_effect=HTTPException(status_code=404, detail="Not found")),
        ) as check_access:
            with self.assertRaises(HTTPException) as raised:
                await retry_failed_ingestion(
                    document_id=document.id,
                    current_user=SimpleNamespace(id=8, role="editor"),
                    db=_FakeDb(document),
                )
        self.assertEqual(raised.exception.status_code, 404)
        check_access.assert_awaited_once_with(91, unittest.mock.ANY, unittest.mock.ANY)

        unowned_document = _document(tender_id=None, uploaded_by=8)
        with self.assertRaises(HTTPException) as unowned:
            await retry_failed_ingestion(
                document_id=unowned_document.id,
                current_user=SimpleNamespace(id=5, role="editor"),
                db=_FakeDb(unowned_document),
            )
        self.assertEqual(unowned.exception.status_code, 404)

    def test_monitor_error_metadata_never_returns_raw_traceback_or_failure_text(self) -> None:
        safe = _safe_monitor_metadata(_document().metadata_json)

        self.assertEqual(safe["custom"], "keep")
        self.assertNotIn("message", safe["ingestion_observability"]["failure"])
        self.assertNotIn(
            "error_message",
            safe["ingestion_observability"]["stages"]["parse"],
        )
        self.assertNotIn("database password", str(safe))
        self.assertNotIn("private traceback", str(safe))
        self.assertEqual(
            SAFE_FAILURE_MESSAGE,
            "Ingestion non riuscita. Riprova; se il problema persiste, contatta un amministratore.",
        )

    def test_retry_route_is_registered(self) -> None:
        route_methods = {
            (route.path, method)
            for route in router.routes
            for method in route.methods
        }
        self.assertIn(("/{document_id}/retry", "POST"), route_methods)

    def test_retry_endpoint_returns_only_safe_enqueue_fields(self) -> None:
        document = _document()
        db = _FakeDb(document)
        task_api = SimpleNamespace(delay=Mock(return_value=SimpleNamespace(id="task-safe")))
        app = FastAPI()
        app.include_router(router, prefix="/api/ingestions")
        app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(
            id=5,
            role="editor",
        )
        app.dependency_overrides[get_db] = lambda: db

        with patch.dict(
            "sys.modules",
            {"app.tasks": SimpleNamespace(index_document_task=task_api)},
        ):
            with TestClient(app) as client:
                response = client.post("/api/ingestions/37/retry")

        self.assertEqual(response.status_code, 202)
        self.assertEqual(
            response.json(),
            {
                "document_id": 37,
                "task_id": "task-safe",
                "status": "queued",
                "message": "Ingestion retry queued.",
            },
        )
        self.assertNotIn("Traceback", response.text)
        self.assertNotIn("tenderwriter/", response.text)

    async def test_enqueue_failure_rolls_back_without_returning_internal_error(self) -> None:
        document = _document()
        db = _FakeDb(document)
        task_api = SimpleNamespace(delay=Mock(side_effect=RuntimeError("secret broker URL")))

        with patch.dict(
            "sys.modules",
            {"app.tasks": SimpleNamespace(index_document_task=task_api)},
        ):
            with self.assertRaises(HTTPException) as raised:
                await retry_failed_ingestion(
                    document_id=document.id,
                    current_user=SimpleNamespace(id=5, role="editor"),
                    db=db,
                )

        self.assertEqual(raised.exception.status_code, 503)
        self.assertEqual(
            raised.exception.detail,
            "Unable to queue the retry. Please try again later.",
        )
        self.assertNotIn("secret broker URL", raised.exception.detail)
        db.rollback.assert_awaited_once()
        db.commit.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
