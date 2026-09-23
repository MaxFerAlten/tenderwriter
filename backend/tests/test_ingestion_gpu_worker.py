"""Tests for dedicated GPU ingestion worker startup."""

from __future__ import annotations

import sys
import types
from unittest.mock import Mock, patch

import pytest

from app.celery import celery_app
from app.config import settings
from app.ingestion.worker import warm_ingestion_worker
from app.rag.embedder import Embedder


def test_index_document_task_routes_to_ingestion_gpu_queue() -> None:
    route = celery_app.conf.task_routes["app.tasks.index_document_task"]

    assert route["queue"] == settings.ingestion_queue_name
    assert route["routing_key"] == settings.ingestion_queue_name


def test_warm_ingestion_worker_only_loads_models_for_gpu_role() -> None:
    embedder = Mock()

    with patch("app.ingestion.worker.get_embedder", return_value=embedder):
        assert warm_ingestion_worker(role="general") is None
        warm_ingestion_worker(role="ingestion_gpu")

    embedder.warm_up.assert_called_once()


def test_embedder_rejects_missing_required_gpu() -> None:
    fake_torch = types.SimpleNamespace(
        cuda=types.SimpleNamespace(is_available=lambda: False),
    )
    embedder = Embedder(device="cuda")

    with (
        patch.dict(sys.modules, {"torch": fake_torch}),
        pytest.raises(RuntimeError, match="GPU"),
    ):
        embedder.validate_device(require_gpu=True, allow_cpu_fallback=False)
