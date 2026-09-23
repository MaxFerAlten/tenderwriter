"""
TenderWriter — Embedding Model Wrapper

Wraps sentence-transformers for generating text embeddings with batch
processing and optional caching.
"""

from __future__ import annotations

from functools import lru_cache

import numpy as np
import structlog

from app.config import settings

logger = structlog.get_logger()


class Embedder:
    """
    Generates dense vector embeddings for text using sentence-transformers.

    Supports batch processing and device selection (CPU/GPU).
    """

    def __init__(
        self,
        model_name: str | None = None,
        device: str | None = None,
        batch_size: int | None = None,
    ):
        self.model_name = model_name or settings.embedding_model
        self.device = device or settings.embedding_device
        self.batch_size = batch_size or settings.embedding_batch_size
        self._model = None

    @property
    def model(self):
        """Lazy-load the embedding model."""
        if self._model is None:
            from sentence_transformers import SentenceTransformer

            logger.info(
                "Loading embedding model",
                model=self.model_name,
                device=self.device,
            )
            self._model = SentenceTransformer(
                self.model_name,
                device=self.device,
            )
            logger.info(
                "Embedding model loaded",
                dimension=self._model.get_sentence_embedding_dimension(),
            )
        return self._model

    @property
    def dimension(self) -> int:
        """Return the embedding vector dimension."""
        return self.model.get_sentence_embedding_dimension()

    @property
    def resolved_device(self) -> str:
        """Return the device actually used by the loaded model."""
        return str(getattr(self.model, "device", self.device))

    def validate_device(
        self,
        *,
        require_gpu: bool = False,
        allow_cpu_fallback: bool = True,
    ) -> str:
        """Validate GPU visibility before loading a large embedding model."""

        requested_device = str(self.device or "cpu").casefold()
        requests_gpu = requested_device.startswith(("cuda", "rocm"))
        if requests_gpu:
            import torch

            if torch.cuda.is_available():
                return self.device
            if allow_cpu_fallback and not require_gpu:
                logger.warning(
                    "Requested embedding GPU is unavailable; falling back to CPU",
                    requested_device=self.device,
                )
                self.device = "cpu"
                return self.device
            raise RuntimeError(
                f"GPU embedding device '{self.device}' was requested but no GPU is available"
            )

        if require_gpu:
            raise RuntimeError(
                f"GPU is required for ingestion but embedding device is '{self.device}'"
            )
        return self.device

    def warm_up(
        self,
        *,
        require_gpu: bool = False,
        allow_cpu_fallback: bool = True,
    ) -> str:
        """Load the model and execute one small inference batch."""

        self.validate_device(
            require_gpu=require_gpu,
            allow_cpu_fallback=allow_cpu_fallback,
        )
        self.embed_batch(["TenderWriter ingestion warm-up"])
        return self.resolved_device

    def embed(self, text: str) -> np.ndarray:
        """Embed a single text string. Returns a 1D numpy array."""
        return self.model.encode(
            text,
            normalize_embeddings=True,
            show_progress_bar=False,
        )

    def embed_batch(self, texts: list[str]) -> np.ndarray:
        """
        Embed a batch of texts. Returns a 2D numpy array (N x dimension).

        Processes in batches of `self.batch_size` to manage memory.
        """
        if not texts:
            return np.array([])

        logger.debug("Embedding batch", count=len(texts), batch_size=self.batch_size)

        embeddings = self.model.encode(
            texts,
            batch_size=self.batch_size,
            normalize_embeddings=True,
            show_progress_bar=False,
        )

        logger.debug("Embedding complete", shape=embeddings.shape)
        return embeddings

    def embed_query(self, query: str) -> np.ndarray:
        """
        Embed a query string.

        For asymmetric models (like BGE), prepend the query instruction.
        """
        # BGE models require a query prefix for retrieval
        if "bge" in self.model_name.lower():
            query = f"Represent this sentence for searching relevant passages: {query}"

        return self.embed(query)


@lru_cache(maxsize=1)
def get_embedder() -> Embedder:
    """Singleton factory for the embedder instance."""
    return Embedder()
