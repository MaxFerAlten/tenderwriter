"""Tests for document-level embedding batches and vector reuse."""

from __future__ import annotations

import asyncio
import sys
import types
from unittest.mock import patch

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

from app.ingestion.pipeline import IngestionPipeline
from app.rag.chunker import ChunkMetadata, SemanticChunker, TextChunk
from app.rag.dense_retriever import DenseRetriever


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
        self.upserts: list[tuple[str, list]] = []

    def upsert(self, *, collection_name: str, points: list, **_kwargs) -> None:
        self.upserts.append((collection_name, points))


class _BatchRagEngine:
    def __init__(self) -> None:
        self.generator = None
        self.batch_calls: list[list[tuple[str, ChunkMetadata]]] = []

    def chunk_and_embed_batch(
        self,
        inputs: list[tuple[str, ChunkMetadata]],
    ) -> list[TextChunk]:
        self.batch_calls.append(inputs)
        return [TextChunk(text=text, metadata=metadata) for text, metadata in inputs]

    def index_chunks(self, chunks: list[TextChunk]) -> list[str]:
        return [f"point-{index}" for index, _ in enumerate(chunks)]


def test_chunk_inputs_embeds_all_sentences_and_final_chunks_in_two_batches() -> None:
    embedder = _RecordingEmbedder()
    chunker = SemanticChunker(
        embedder=embedder,
        min_chunk_size=1,
        max_chunk_size=1000,
        similarity_threshold=-1.0,
    )
    inputs = [
        ("First sentence. Second sentence.", ChunkMetadata(document_id=1)),
        ("Third sentence. Fourth sentence.", ChunkMetadata(document_id=1)),
    ]

    chunks = chunker.chunk_inputs(inputs)

    assert len(embedder.calls) == 2
    assert embedder.calls[0] == [
        "First sentence.",
        "Second sentence.",
        "Third sentence.",
        "Fourth sentence.",
    ]
    assert embedder.calls[1] == [chunk.text for chunk in chunks]
    assert [chunk.metadata.chunk_index for chunk in chunks] == list(range(len(chunks)))
    assert all(chunk.vector is not None for chunk in chunks)


def test_dense_index_reuses_precomputed_vectors() -> None:
    embedder = _RecordingEmbedder()
    retriever = DenseRetriever(embedder)
    retriever.client = _RecordingQdrant()
    vectors = np.array([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]], dtype=np.float32)

    point_ids = retriever.index_chunks(
        ["first", "second"],
        [{"document_id": 1, "chunk_index": 0}, {"document_id": 1, "chunk_index": 1}],
        embeddings=vectors,
    )

    assert len(point_ids) == 2
    assert embedder.calls == []
    assert len(retriever.client.upserts) == 1


def test_dense_index_rejects_invalid_precomputed_vectors_before_upsert() -> None:
    embedder = _RecordingEmbedder()
    retriever = DenseRetriever(embedder)
    retriever.client = _RecordingQdrant()

    try:
        retriever.index_chunks(
            ["first", "second"],
            [{"document_id": 1}, {"document_id": 1}],
            embeddings=np.array([[1.0, 0.0, 0.0]], dtype=np.float32),
        )
    except ValueError as exc:
        assert "count" in str(exc).casefold()
    else:
        raise AssertionError("Expected invalid vector count to fail")

    assert retriever.client.upserts == []


def test_pipeline_chunks_all_document_inputs_in_one_call() -> None:
    rag_engine = _BatchRagEngine()
    pipeline = IngestionPipeline(rag_engine)
    elements = [
        {"type": "Text", "text": "First page.", "metadata": {"page_number": 1}},
        {"type": "Text", "text": "Second page.", "metadata": {"page_number": 2}},
    ]

    with patch.object(pipeline, "_parse_document", return_value=elements):
        stats = asyncio.run(
            pipeline.ingest_file(
                file_path="document.pdf",
                document_id=12,
                doc_type="general",
            )
        )

    assert stats["chunks"] == 2
    assert len(rag_engine.batch_calls) == 1
    assert len(rag_engine.batch_calls[0]) == 2
