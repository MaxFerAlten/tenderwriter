"""Focused tests for SemanticChunker text-quality fixes.

Covers PDF line-break hyphenation repair, min-size chunk merging (no tiny
chunks), max-size enforcement, and sentence overlap between chunks.
"""

import numpy as np

from app.rag.chunker import ChunkMetadata, SemanticChunker, TextChunk


def test_repair_hyphenation_joins_line_breaks():
    chunker = SemanticChunker()
    assert chunker._repair_hyphenation("Premat- urata") == "Prematurata"
    assert chunker._repair_hyphenation("Clarifica- tion") == "Clarification"
    assert chunker._repair_hyphenation("maneu- verable") == "maneuverable"


def test_repair_hyphenation_preserves_legit_hyphens():
    chunker = SemanticChunker()
    assert chunker._repair_hyphenation("e-mail - address") == "e-mail - address"
    assert chunker._repair_hyphenation("2024- 2025") == "2024- 2025"
    assert chunker._repair_hyphenation("state-of-the-art") == "state-of-the-art"


class _OrthogonalEmbedder:
    """Orthogonal embeddings between sentences => a split point at every sentence."""

    def embed_batch(self, texts):
        vectors = []
        for i, _ in enumerate(texts):
            vec = np.zeros(64)
            vec[i % 64] = 1.0
            vectors.append(vec)
        return vectors


def test_semantic_chunking_enforces_min_and_max_size():
    sentences = [f"Sentence number {i} carries meaningful content here." for i in range(40)]
    chunker = SemanticChunker(
        embedder=_OrthogonalEmbedder(),
        min_chunk_size=200,
        max_chunk_size=1500,
        overlap_sentences=1,
    )
    chunks = chunker.chunk_text(" ".join(sentences))
    sizes = [len(chunk.text) for chunk in chunks]

    assert chunks, "expected at least one chunk"
    # Only the trailing chunk may fall below the minimum size.
    assert all(size >= 200 for size in sizes[:-1])
    assert all(size <= 1500 for size in sizes)
    assert [chunk.metadata.chunk_index for chunk in chunks] == list(range(len(chunks)))


def test_apply_overlap_prepends_previous_tail():
    chunker = SemanticChunker(overlap_sentences=1)
    texts = ["Alpha beta gamma. Delta epsilon.", "Zeta eta theta."]
    result = chunker._apply_overlap(texts)

    assert result[0] == texts[0]
    assert result[1].startswith("Delta epsilon.")


def _chunk(text: str) -> TextChunk:
    return TextChunk(text=text, metadata=ChunkMetadata())


def test_merge_short_chunks_absorbs_tiny_chunks():
    chunker = SemanticChunker(min_chunk_size=200, max_chunk_size=1500)
    merged = chunker._merge_short_chunks(
        [_chunk("j"), _chunk("a"), _chunk("x" * 300), _chunk("tiny.")]
    )

    assert all(len(chunk.text) >= 200 for chunk in merged)


def test_merge_short_chunks_keeps_large_chunks_separate():
    chunker = SemanticChunker(min_chunk_size=200, max_chunk_size=1500)
    merged = chunker._merge_short_chunks([_chunk("a" * 400), _chunk("b" * 400)])

    assert len(merged) == 2


def test_chunk_inputs_merges_short_inputs():
    inputs = [
        ("j", ChunkMetadata()),
        ("a", ChunkMetadata()),
        ("A sufficiently long sentence carries meaningful content here.", ChunkMetadata()),
        ("Another sufficiently long sentence carries meaningful content here.", ChunkMetadata()),
        ("tiny.", ChunkMetadata()),
    ]
    chunker = SemanticChunker(
        embedder=_OrthogonalEmbedder(),
        min_chunk_size=200,
        max_chunk_size=1500,
        overlap_sentences=1,
    )
    chunks = chunker.chunk_inputs(inputs)

    assert chunks
    assert all(len(chunk.text) > 2 for chunk in chunks)
    assert [chunk.metadata.chunk_index for chunk in chunks] == list(range(len(chunks)))
