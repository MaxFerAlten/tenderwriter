# ruff: noqa: E402
"""Tests for the runtime Graphfy feature toggle and eligibility gate."""

from __future__ import annotations

import os
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

_TEST_ENV = {
    "APP_SECRET_KEY": "alpha-key-123456789012345678901234567890",
    "ADMIN_PASSWORD": "test-admin-password-1234567890",
    "DATABASE_URL": "postgresql+asyncpg://tester:securepass@localhost:5432/tenderwriter",
    "NEO4J_PASSWORD": "test-neo4j-password-1234567890",
    "MINIO_SECRET_KEY": "test-minio-password-1234567890",
    "ONLYOFFICE_JWT_SECRET": "office-jwt-token-12345678901234567890",
}
for key, value in _TEST_ENV.items():
    os.environ.setdefault(key, value)

from app.api.graphfy_enrichment import _resolve_feature_enabled
from app.models import AppSettings, GraphfyEnrichmentStatus, IngestionStatus
from app.services.graphfy_enrichment_runs import (
    GraphfyRunBlocked,
    build_document_row,
    create_graphfy_enrichment_run,
)


def _document() -> SimpleNamespace:
    return SimpleNamespace(
        id=1,
        filename="supercazzola_draft.pdf",
        tender_id=5,
        ingestion_status=IngestionStatus.COMPLETED,
        ingestion_progress=1.0,
        storage_object_name="supercazzola_draft.pdf",
        file_url=None,
        created_at=None,
    )


def _db_with_row(row: object | None) -> object:
    return SimpleNamespace(
        execute=AsyncMock(
            return_value=SimpleNamespace(scalar_one_or_none=lambda: row)
        )
    )


class GraphfyFeatureResolutionTests(unittest.IsolatedAsyncioTestCase):
    async def test_falls_back_to_settings_when_no_override(self) -> None:
        with patch("app.config.settings.rag_graphify_enrichment_enabled", False):
            enabled = await _resolve_feature_enabled(_db_with_row(None))
        self.assertFalse(enabled)

        with patch("app.config.settings.rag_graphify_enrichment_enabled", True):
            enabled = await _resolve_feature_enabled(_db_with_row(None))
        self.assertTrue(enabled)

    async def test_runtime_override_wins_over_settings(self) -> None:
        row = AppSettings(data={"graphfy_enrichment_enabled": True})
        with patch("app.config.settings.rag_graphify_enrichment_enabled", False):
            enabled = await _resolve_feature_enabled(_db_with_row(row))
        self.assertTrue(enabled)

        row.data = {"graphfy_enrichment_enabled": False}
        with patch("app.config.settings.rag_graphify_enrichment_enabled", True):
            enabled = await _resolve_feature_enabled(_db_with_row(row))
        self.assertFalse(enabled)

    async def test_non_boolean_override_is_ignored(self) -> None:
        row = AppSettings(data={"graphfy_enrichment_enabled": "yes"})
        with patch("app.config.settings.rag_graphify_enrichment_enabled", True):
            enabled = await _resolve_feature_enabled(_db_with_row(row))
        self.assertTrue(enabled)

    async def test_create_run_blocks_when_feature_disabled(self) -> None:
        document = _document()
        first_result = SimpleNamespace(scalar_one_or_none=lambda: document)
        second_result = SimpleNamespace(scalar_one_or_none=lambda: None)
        db = SimpleNamespace(
            execute=AsyncMock(side_effect=[first_result, second_result]),
            add=Mock(),
            commit=AsyncMock(),
        )

        with self.assertRaises(GraphfyRunBlocked):
            await create_graphfy_enrichment_run(
                db,
                document_id=1,
                created_by=9,
                feature_enabled=False,
            )
        db.add.assert_not_called()


class GraphfyGateTests(unittest.TestCase):
    def test_build_document_row_respects_disabled_feature(self) -> None:
        row = build_document_row(
            _document(),
            "Tender",
            None,
            feature_enabled=False,
        )
        self.assertFalse(row["can_start"])
        self.assertEqual(
            row["blocked_reason"],
            "Graphfy enrichment is disabled by configuration.",
        )

    def test_build_document_row_allows_enabled_eligible_document(self) -> None:
        row = build_document_row(
            _document(),
            "Tender",
            None,
            feature_enabled=True,
        )
        self.assertTrue(row["can_start"])
        self.assertIsNone(row["blocked_reason"])


if __name__ == "__main__":
    unittest.main()