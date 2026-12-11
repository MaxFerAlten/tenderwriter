from __future__ import annotations

import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from app.ingestion.pipeline import (
    chunking_mode_for_provider,
    indexing_mode_for_provider,
    resolve_ingestion_chunking_mode,
    resolve_ingestion_modes,
)
from app.rag.chunker import ChunkMetadata, SemanticChunker


class _NoEmbedding:
    def embed_batch(self, texts: list[str]):
        raise AssertionError(f"Deterministic chunking requested embeddings for {texts!r}")


class CopilotDeterministicChunkingTests(unittest.IsolatedAsyncioTestCase):
    async def test_active_copilot_target_selects_deterministic_ingestion(self) -> None:
        db = object()
        policy = SimpleNamespace(target_provider="copilot")
        with patch(
            "app.privacy_policy.resolve_effective_privacy_policy",
            new=AsyncMock(return_value=policy),
        ) as resolve_policy:
            mode = await resolve_ingestion_chunking_mode(db)

        self.assertEqual(mode, "deterministic")
        resolve_policy.assert_awaited_once_with(db, route_key="tender")
        self.assertEqual(chunking_mode_for_provider("openrouter"), "semantic")
        self.assertEqual(chunking_mode_for_provider(None), "semantic")
        self.assertEqual(indexing_mode_for_provider("copilot"), "lexical_only")
        self.assertEqual(indexing_mode_for_provider("openrouter"), "hybrid")
        chunks = SemanticChunker(
            embedder=_NoEmbedding(),
            min_chunk_size=1,
            max_chunk_size=64,
            mode=mode,
        ).chunk_text("Prima frase. Seconda frase.")
        self.assertEqual("".join(chunk.text for chunk in chunks), "Prima frase. Seconda frase.")

    async def test_resolver_keeps_non_copilot_providers_on_hybrid_indexing(self) -> None:
        db = object()
        policy = SimpleNamespace(target_provider="openrouter")
        with patch(
            "app.privacy_policy.resolve_effective_privacy_policy",
            new=AsyncMock(return_value=policy),
        ):
            modes = await resolve_ingestion_modes(db)

        self.assertEqual(modes, ("semantic", "hybrid"))

    def test_long_text_respects_limit_and_preserves_every_character_in_order(self) -> None:
        text = (
            "Prima frase completa. "
            + ("parola-lunga-" * 90)
            + " ultima frase completa con coda finale."
        )
        max_chunk_size = 128
        chunker = SemanticChunker(
            embedder=_NoEmbedding(),
            min_chunk_size=20,
            max_chunk_size=max_chunk_size,
            mode="deterministic",
        )

        chunks = chunker.chunk_text(
            text,
            ChunkMetadata(document_id=27, source_file="gara.txt"),
        )

        self.assertGreater(len(chunks), 1)
        self.assertTrue(all(0 < len(chunk.text) <= max_chunk_size for chunk in chunks))
        self.assertEqual("".join(chunk.text for chunk in chunks), text)
        self.assertEqual([chunk.metadata.chunk_index for chunk in chunks], list(range(len(chunks))))
        self.assertTrue(all(chunk.metadata.document_id == 27 for chunk in chunks))

    def test_sentence_boundary_is_preferred_and_final_tail_is_not_dropped(self) -> None:
        text = "Prima frase. Seconda frase. Terza frase conclusiva."
        chunker = SemanticChunker(
            embedder=_NoEmbedding(),
            min_chunk_size=1,
            max_chunk_size=17,
            mode="deterministic",
        )

        chunks = chunker.chunk_text(text)

        self.assertEqual(chunks[0].text, "Prima frase. ")
        self.assertEqual("".join(chunk.text for chunk in chunks), text)
        self.assertTrue(chunks[-1].text.endswith("conclusiva."))
