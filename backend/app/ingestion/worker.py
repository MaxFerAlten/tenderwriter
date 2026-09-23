"""Startup helpers for the dedicated ingestion GPU worker."""

from __future__ import annotations

import os

import structlog

from app.config import settings
from app.rag.embedder import get_embedder

logger = structlog.get_logger()


def warm_ingestion_worker(*, role: str | None = None):
    """Load the embedding model only inside the dedicated ingestion worker."""

    worker_role = role or os.getenv("INGESTION_WORKER_ROLE", "general")
    if worker_role != "ingestion_gpu" or not settings.ingestion_model_warmup_enabled:
        return None

    embedder = get_embedder()
    device = embedder.warm_up(
        require_gpu=settings.ingestion_require_gpu,
        allow_cpu_fallback=settings.ingestion_allow_cpu_fallback,
    )
    logger.info("Ingestion embedding model warmed", device=device)
    return device
