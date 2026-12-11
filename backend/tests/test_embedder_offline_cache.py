from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from app.rag.chunker import SemanticChunker
from app.rag.embedder import Embedder, EmbeddingModelUnavailableError, _find_http_status


class EmbeddingModelOfflineCacheTests(unittest.TestCase):
    def test_http_status_is_found_in_wrapped_hub_errors(self) -> None:
        hub_error = OSError("Hugging Face request failed")
        hub_error.response = SimpleNamespace(status_code=403)
        error = OSError("Transformers could not load model")
        error.__cause__ = hub_error

        self.assertEqual(_find_http_status(error), 403)

    def test_chunking_reports_missing_model_cache_in_offline_mode(self) -> None:
        with tempfile.TemporaryDirectory() as temporary_directory:
            cache_home = Path(temporary_directory)
            with (
                patch.dict(
                    os.environ,
                    {
                        "HF_HOME": str(cache_home),
                        "HF_HUB_CACHE": str(cache_home / "hub"),
                        "HF_HUB_OFFLINE": "1",
                        "TRANSFORMERS_OFFLINE": "0",
                    },
                ),
            ):
                chunker = SemanticChunker(
                    embedder=Embedder(model_name="BAAI/bge-base-en-v1.5")
                )
                with self.assertRaises(EmbeddingModelUnavailableError) as error:
                    chunker.chunk_text("Prima frase. Seconda frase.")

        message = str(error.exception)
        self.assertIn("BAAI/bge-base-en-v1.5", message)
        self.assertIn(str(cache_home / "hub"), message)
        self.assertIn("modalità offline", message)
        self.assertIn("HF_HUB_OFFLINE=1", message)


if __name__ == "__main__":
    unittest.main()
