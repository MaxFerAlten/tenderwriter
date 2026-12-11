"""
TenderWriter — Semantic Chunker

Splits documents into semantically coherent chunks by detecting topic shifts
using embedding similarity between consecutive sentences/paragraphs.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Literal

import structlog

logger = structlog.get_logger()
ChunkingMode = Literal["semantic", "deterministic"]

# Matches PDF line-break hyphenation: word char + hyphen + whitespace + word
# char (e.g. "Premat- urata"). Used to rejoin words split across a line break.
_HYPHEN_BREAK_RE = re.compile(r"(\w)-\s+(\w)")


@dataclass
class ChunkMetadata:
    """Metadata attached to each chunk."""

    document_id: int | None = None
    tender_id: int | None = None
    source_file: str = ""
    source_document_ref: str = ""
    filename: str = ""
    section_title: str = ""
    page_number: int | None = None
    chunk_index: int = 0
    doc_type: str = ""
    extra: dict = field(default_factory=dict)


@dataclass
class TextChunk:
    """A chunk of text with metadata."""

    text: str
    metadata: ChunkMetadata
    vector: Any | None = field(default=None, repr=False)


class SemanticChunker:
    """
    Splits text into chunks based on semantic similarity between sentences.

    Uses a sliding window to detect topic boundaries by measuring cosine
    similarity of embeddings between consecutive groups of sentences.
    When similarity drops below a threshold, a chunk boundary is inserted.

    Falls back to fixed-size chunking if embeddings are unavailable.
    """

    def __init__(
        self,
        embedder=None,
        min_chunk_size: int = 300,
        max_chunk_size: int = 1200,
        similarity_threshold: float = 0.45,
        overlap_sentences: int = 0,
        mode: ChunkingMode = "semantic",
    ):
        self.embedder = embedder
        self.min_chunk_size = min_chunk_size
        self.max_chunk_size = max_chunk_size
        self.similarity_threshold = similarity_threshold
        self.overlap_sentences = overlap_sentences
        self.mode = mode

    def _split_sentences(self, text: str) -> list[str]:
        """Split text into sentences using regex, preserving numbers and parens."""
        sentences = re.split(r"(?<=[.!?;:])\s+", text.strip())
        return [s.strip() for s in sentences if s.strip()]

    def _repair_hyphenation(self, text: str) -> str:
        """Rejoin PDF line-break hyphens: 'Premat- urata' -> 'Prematura'.

        Only joins when a hyphen is glued to the preceding word and followed by
        whitespace (the classic line-break pattern). Spaced dashes (' - ') and
        in-word hyphens ('e-mail') are left untouched. Digit-digit ranges
        ('2024- 2025') are preserved to avoid mangling numbers.
        """
        if "-" not in text:
            return text

        def _join(match: re.Match) -> str:
            before, after = match.group(1), match.group(2)
            if before.isdigit() and after.isdigit():
                return match.group(0)
            return f"{before}{after}"

        return _HYPHEN_BREAK_RE.sub(_join, text)

    def _cosine_similarity(self, vec_a, vec_b) -> float:
        """Compute cosine similarity between two vectors."""
        import numpy as np

        dot = np.dot(vec_a, vec_b)
        norm = np.linalg.norm(vec_a) * np.linalg.norm(vec_b)
        return float(dot / norm) if norm > 0 else 0.0

    def chunk_text(
        self,
        text: str,
        metadata: ChunkMetadata | None = None,
        *,
        mode: ChunkingMode | None = None,
    ) -> list[TextChunk]:
        """
        Split text semantically or deterministically while keeping source order.

        Deterministic mode avoids loading the embedding model and preserves the
        exact source text when concatenating the resulting chunks.
        """
        if not text:
            return []

        metadata = metadata or ChunkMetadata()
        selected_mode = mode or self.mode
        if selected_mode == "deterministic":
            return self._deterministic_chunk(text, metadata)

        if not text.strip():
            return []

        text = self._repair_hyphenation(text)
        sentences = self._split_sentences(text)

        if len(sentences) <= 1:
            return [TextChunk(text=text.strip(), metadata=metadata)]

        # If no embedder, use fixed-size chunking
        if self.embedder is None:
            return self._fixed_size_chunk(sentences, metadata)

        return self._semantic_chunk(sentences, metadata)

    def chunk_inputs(
        self,
        inputs: list[tuple[str, ChunkMetadata]],
    ) -> list[TextChunk]:
        """Chunk all document inputs using document-level embedding batches."""

        prepared: list[tuple[list[str], ChunkMetadata]] = []
        all_sentences: list[str] = []
        for text, metadata in inputs:
            text = self._repair_hyphenation(text)
            text = self._repair_hyphenation(text)
            sentences = self._split_sentences(text)
            if not sentences:
                continue
            prepared.append((sentences, metadata))
            all_sentences.extend(sentences)

        if not prepared:
            return []

        if self.embedder is None:
            chunks = [
                chunk
                for sentences, metadata in prepared
                for chunk in self._fixed_size_chunk(sentences, metadata)
            ]
        else:
            sentence_embeddings = self.embedder.embed_batch(all_sentences)
            chunks = []
            offset = 0
            for sentences, metadata in prepared:
                end = offset + len(sentences)
                if len(sentences) == 1:
                    input_chunks = [TextChunk(text=sentences[0], metadata=metadata)]
                else:
                    input_chunks = self._semantic_chunk_with_embeddings(
                        sentences,
                        metadata,
                        sentence_embeddings[offset:end],
                    )
                chunks.extend(input_chunks)
                offset = end

        chunks = self._merge_short_chunks(chunks)

        for chunk_index, chunk in enumerate(chunks):
            chunk.metadata.chunk_index = chunk_index

        if self.embedder is not None and chunks:
            final_embeddings = self.embedder.embed_batch([chunk.text for chunk in chunks])
            for chunk, vector in zip(chunks, final_embeddings, strict=True):
                chunk.vector = vector

        return chunks

    def _deterministic_chunk(
        self,
        text: str,
        base_metadata: ChunkMetadata,
    ) -> list[TextChunk]:
        """Split at sentence/word boundaries, with a hard limit for long tokens."""
        if self.max_chunk_size < 1:
            raise ValueError("max_chunk_size must be greater than zero")

        pieces: list[str] = []
        start = 0
        while start < len(text):
            hard_end = min(start + self.max_chunk_size, len(text))
            if hard_end == len(text):
                end = hard_end
            else:
                window = text[start:hard_end]
                sentence_boundaries = list(re.finditer(r"(?<=[.!?;:])\s+", window))
                whitespace_boundaries = list(re.finditer(r"\s+", window))
                boundary = (
                    sentence_boundaries[-1].end()
                    if sentence_boundaries
                    else whitespace_boundaries[-1].end()
                    if whitespace_boundaries
                    else len(window)
                )
                end = start + boundary

            piece = text[start:end]
            if pieces and len(piece) < self.min_chunk_size:
                if len(pieces[-1]) + len(piece) <= self.max_chunk_size:
                    pieces[-1] += piece
                else:
                    pieces.append(piece)
            else:
                pieces.append(piece)
            start = end

        return [
            TextChunk(
                text=piece,
                metadata=ChunkMetadata(
                    **{**base_metadata.__dict__, "chunk_index": index}
                ),
            )
            for index, piece in enumerate(pieces)
        ]

    def _semantic_chunk(
        self,
        sentences: list[str],
        base_metadata: ChunkMetadata,
    ) -> list[TextChunk]:
        """Chunk using embedding similarity to detect topic shifts."""

        embeddings = self.embedder.embed_batch(sentences)
        return self._semantic_chunk_with_embeddings(sentences, base_metadata, embeddings)

    def _semantic_chunk_with_embeddings(
        self,
        sentences: list[str],
        base_metadata: ChunkMetadata,
        embeddings,
    ) -> list[TextChunk]:
        """Chunk sentences using embeddings already computed by the caller.

        Topic shifts (similarity below the threshold) define preferred chunk
        boundaries, but a boundary is only honoured once the running chunk has
        reached ``min_chunk_size``. Heavily fragmented text (common with PDF
        extractions) is therefore merged upward instead of yielding tiny
        chunks, while ``max_chunk_size`` is always respected.
        """

        # Find split points by measuring similarity between consecutive sentences
        split_points: list[int] = []
        for i in range(1, len(sentences)):
            sim = self._cosine_similarity(embeddings[i - 1], embeddings[i])
            if sim < self.similarity_threshold:
                split_points.append(i)

        bounds = [0, *split_points, len(sentences)]
        segments = [
            " ".join(sentences[bounds[i] : bounds[i + 1]]).strip()
            for i in range(len(bounds) - 1)
        ]
        segments = [segment for segment in segments if segment]
        if not segments:
            return []

        # Greedily group segments. Close a chunk at a topic shift only when the
        # running chunk is already >= min_chunk_size; always close before max.
        chunk_texts: list[str] = []
        current: list[str] = []
        current_len = 0
        for segment in segments:
            added = len(segment) + (1 if current else 0)
            if current and (
                current_len + added > self.max_chunk_size
                or current_len >= self.min_chunk_size
            ):
                chunk_texts.append(" ".join(current))
                current = []
                current_len = 0
                added = len(segment)
            current.append(segment)
            current_len += added
        if current:
            chunk_texts.append(" ".join(current))

        # Fold a too-small trailing chunk into the previous one when it fits.
        if (
            len(chunk_texts) >= 2
            and len(chunk_texts[-1]) < self.min_chunk_size
            and len(chunk_texts[-2]) + 1 + len(chunk_texts[-1]) <= self.max_chunk_size
        ):
            chunk_texts[-2] = f"{chunk_texts[-2]} {chunk_texts[-1]}"
            chunk_texts.pop()

        chunk_texts = self._apply_overlap(chunk_texts)

        # Final pass: split any chunks that exceed max_chunk_size
        final_chunks: list[TextChunk] = []
        for text in chunk_texts:
            if len(text) > self.max_chunk_size:
                sub_chunks = self._split_oversized(text, base_metadata, len(final_chunks))
                final_chunks.extend(sub_chunks)
            else:
                meta = ChunkMetadata(**{k: v for k, v in base_metadata.__dict__.items()})
                meta.chunk_index = len(final_chunks)
                final_chunks.append(TextChunk(text=text, metadata=meta))

        logger.debug("Semantic chunking complete", num_chunks=len(final_chunks))
        return final_chunks

    def _apply_overlap(self, chunk_texts: list[str]) -> list[str]:
        """Prepend the last ``overlap_sentences`` sentences of the previous chunk.

        Overlap keeps boundary context recallable across adjacent chunks. It is
        skipped for a candidate chunk when the overlap would exceed
        ``max_chunk_size``.
        """
        if self.overlap_sentences <= 0 or len(chunk_texts) < 2:
            return chunk_texts

        result: list[str] = []
        prev_sentences: list[str] = []
        for text in chunk_texts:
            sentences = self._split_sentences(text)
            if result and prev_sentences:
                overlap = prev_sentences[-self.overlap_sentences :]
                candidate = " ".join([*overlap, *sentences])
                if len(candidate) <= self.max_chunk_size:
                    text = candidate
                    sentences = self._split_sentences(text)
            result.append(text)
            prev_sentences = sentences
        return result

    def _merge_short_chunks(self, chunks: list[TextChunk]) -> list[TextChunk]:
        """Fold chunks below ``min_chunk_size`` into the previous chunk.

        ``chunk_inputs`` chunks each document input independently, so a short
        input (a title-only section, a sparse page, or a PDF extraction artefact)
        yields a tiny chunk that the per-call greedy loop cannot fill. This pass
        absorbs such a chunk into the preceding one — and lets a leading short
        chunk absorb the chunk after it — while respecting ``max_chunk_size``, so
        the minimum size holds document-wide rather than only within a call. Two
        chunks that are both at or above the minimum are never merged.
        """
        if len(chunks) <= 1:
            return chunks

        merged: list[TextChunk] = []
        for chunk in chunks:
            previous = merged[-1] if merged else None
            if (
                previous is not None
                and (
                    len(chunk.text) < self.min_chunk_size
                    or len(previous.text) < self.min_chunk_size
                )
                and len(previous.text) + 1 + len(chunk.text) <= self.max_chunk_size
            ):
                previous.text = f"{previous.text} {chunk.text}"
            else:
                merged.append(chunk)

        return merged

    def _fixed_size_chunk(
        self,
        sentences: list[str],
        base_metadata: ChunkMetadata,
    ) -> list[TextChunk]:
        """Fallback: chunk by accumulating sentences up to max_chunk_size."""
        chunks: list[TextChunk] = []
        current_sentences: list[str] = []
        current_len = 0

        for sentence in sentences:
            if current_len + len(sentence) > self.max_chunk_size and current_sentences:
                text = " ".join(current_sentences)
                meta = ChunkMetadata(**{k: v for k, v in base_metadata.__dict__.items()})
                meta.chunk_index = len(chunks)
                chunks.append(TextChunk(text=text, metadata=meta))

                # Overlap: carry forward last N sentences (only if overlap > 0)
                if self.overlap_sentences > 0:
                    current_sentences = current_sentences[-self.overlap_sentences :]
                    current_len = sum(len(s) for s in current_sentences)
                else:
                    current_sentences = []
                    current_len = 0

            current_sentences.append(sentence)
            current_len += len(sentence)

        # Final chunk
        if current_sentences:
            text = " ".join(current_sentences)
            meta = ChunkMetadata(**{k: v for k, v in base_metadata.__dict__.items()})
            meta.chunk_index = len(chunks)
            chunks.append(TextChunk(text=text, metadata=meta))

        logger.debug("Fixed-size chunking complete", num_chunks=len(chunks))
        return chunks

    def _split_oversized(
        self,
        text: str,
        base_metadata: ChunkMetadata,
        start_index: int,
    ) -> list[TextChunk]:
        """Split text that exceeds max_chunk_size into smaller pieces."""
        words = text.split()
        chunks: list[TextChunk] = []
        current_words: list[str] = []
        current_len = 0

        for word in words:
            if current_len + len(word) + 1 > self.max_chunk_size and current_words:
                chunk_text = " ".join(current_words)
                meta = ChunkMetadata(**{k: v for k, v in base_metadata.__dict__.items()})
                meta.chunk_index = start_index + len(chunks)
                chunks.append(TextChunk(text=chunk_text, metadata=meta))
                current_words = []
                current_len = 0

            current_words.append(word)
            current_len += len(word) + 1

        if current_words:
            chunk_text = " ".join(current_words)
            meta = ChunkMetadata(**{k: v for k, v in base_metadata.__dict__.items()})
            meta.chunk_index = start_index + len(chunks)
            chunks.append(TextChunk(text=chunk_text, metadata=meta))

        return chunks
