"""Upsert batching in DenseRetriever.index_chunks.

Regression for bug/001.md: a single PUT with all points (2532 chunks ≈ 43MB
JSON) exceeds Qdrant's max_request_size_mb (32MB default) and fails with an
immediate 400 that surfaces as WriteTimeout. index_chunks must split upserts
into bounded batches.
"""

from __future__ import annotations

import sys
import types

import numpy as np

try:
    import qdrant_client  # noqa: F401
except ImportError:
    qdrant_module = types.ModuleType("qdrant_client")

    class _PointStruct:
        def __init__(self, **kwargs):
            self.id = kwargs["id"]
            self.vector = kwargs["vector"]
            self.payload = kwargs["payload"]

    qdrant_module.QdrantClient = object
    qdrant_module.models = types.SimpleNamespace(PointStruct=_PointStruct)
    sys.modules["qdrant_client"] = qdrant_module

from app.rag.dense_retriever import QDRANT_UPSERT_BATCH_SIZE, DenseRetriever


class _RecordingEmbedder:
    dimension = 3

    def __init__(self) -> None:
        self.calls: list[list[str]] = []

    def embed_batch(self, texts: list[str]) -> np.ndarray:
        self.calls.append(list(texts))
        return np.array(
            [[float(index + 1), 1.0, 0.5] for index, _ in enumerate(texts)],
            dtype=np.float32,
        )


class _RecordingQdrant:
    def __init__(self) -> None:
        self.upserts: list[tuple[str, list, bool | None]] = []

    def upsert(self, *, collection_name: str, points: list, **kwargs) -> None:
        self.upserts.append((collection_name, points, kwargs.get("wait")))


class _FailingQdrant(_RecordingQdrant):
    def __init__(self, fail_at_call: int) -> None:
        super().__init__()
        self._fail_at_call = fail_at_call

    def upsert(self, *, collection_name: str, points: list, **kwargs) -> None:
        if len(self.upserts) + 1 == self._fail_at_call:
            raise TimeoutError("simulated qdrant failure")
        super().upsert(collection_name=collection_name, points=points, **kwargs)


def _make_inputs(count: int) -> tuple[list[str], list[dict], np.ndarray]:
    texts = [f"chunk {index}" for index in range(count)]
    metadatas = [{"document_id": 1, "chunk_index": index} for index in range(count)]
    vectors = np.tile(
        np.array([1.0, 0.0, 0.5], dtype=np.float32), (count, 1)
    )
    return texts, metadatas, vectors


def test_index_chunks_splits_upserts_into_bounded_batches() -> None:
    embedder = _RecordingEmbedder()
    retriever = DenseRetriever(embedder)
    retriever.client = _RecordingQdrant()
    count = QDRANT_UPSERT_BATCH_SIZE * 2 + 7
    texts, metadatas, vectors = _make_inputs(count)

    point_ids = retriever.index_chunks(texts, metadatas, embeddings=vectors)

    batch_sizes = [len(points) for _, points, _ in retriever.client.upserts]
    assert len(retriever.client.upserts) == 3
    assert all(size <= QDRANT_UPSERT_BATCH_SIZE for size in batch_sizes)
    assert all(wait is True for _, _, wait in retriever.client.upserts)
    assert sum(batch_sizes) == count
    assert len(point_ids) == count


def test_index_chunks_batched_points_preserve_order_and_ids() -> None:
    embedder = _RecordingEmbedder()
    retriever = DenseRetriever(embedder)
    retriever.client = _RecordingQdrant()
    count = QDRANT_UPSERT_BATCH_SIZE + 3
    texts, metadatas, vectors = _make_inputs(count)

    point_ids = retriever.index_chunks(texts, metadatas, embeddings=vectors)

    flattened = [
        point for _, points, _ in retriever.client.upserts for point in points
    ]
    assert [point.id for point in flattened] == point_ids
    assert [point.payload["chunk_index"] for point in flattened] == list(range(count))
    assert all(
        collection == retriever.client.upserts[0][0]
        for collection, _, _ in retriever.client.upserts
    )


def test_index_chunks_small_input_uses_single_upsert() -> None:
    embedder = _RecordingEmbedder()
    retriever = DenseRetriever(embedder)
    retriever.client = _RecordingQdrant()
    texts, metadatas, vectors = _make_inputs(2)

    retriever.index_chunks(texts, metadatas, embeddings=vectors)

    assert len(retriever.client.upserts) == 1


def test_index_chunks_batch_failure_propagates() -> None:
    embedder = _RecordingEmbedder()
    retriever = DenseRetriever(embedder)
    retriever.client = _FailingQdrant(fail_at_call=2)
    count = QDRANT_UPSERT_BATCH_SIZE * 3
    texts, metadatas, vectors = _make_inputs(count)

    try:
        retriever.index_chunks(texts, metadatas, embeddings=vectors)
    except TimeoutError:
        pass
    else:
        raise AssertionError("Expected batch failure to propagate")

    assert len(retriever.client.upserts) == 1
