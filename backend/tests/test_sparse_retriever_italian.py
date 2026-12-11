from __future__ import annotations

import unittest
from unittest.mock import patch

from app.rag.search_metadata import normalize_section_title, safe_search_metadata
from app.rag.sparse_retriever import SparseRetriever


class ItalianSparseRetrieverTests(unittest.TestCase):
    def test_tokenizer_normalizes_accents_apostrophes_and_stems_italian_forms(self):
        retriever = SparseRetriever()

        plural = retriever._tokenize("Le penali e le manutenzioni dell’Amministrazione")
        singular = retriever._tokenize("La penalità e la manutenzione dell'amministrazione")

        self.assertIn("penal", plural)
        self.assertIn("penal", singular)
        self.assertIn("manutenzion", plural)
        self.assertIn("manutenzion", singular)
        self.assertIn("amministr", plural)
        self.assertEqual(plural, singular)

    def test_tokenizer_keeps_acronyms_codes_and_drops_italian_function_words(self):
        retriever = SparseRetriever()

        tokens = retriever._tokenize("È prevista una SLA, CIG e norma ISO-9001.")

        self.assertEqual(tokens, ["previst", "sla", "cig", "norm", "iso-9001"])
        self.assertNotIn("una", tokens)

    def test_suffix_fallback_still_matches_common_italian_inflections_without_nltk(self):
        with patch("app.rag.sparse_retriever._ITALIAN_STEMMER", None):
            retriever = SparseRetriever()
            plural = retriever._tokenize(
                "penali manutenzioni amministrazioni"
            )
            singular = retriever._tokenize(
                "penalita manutenzione amministrazione"
            )

        self.assertEqual(plural, singular)

    def test_bm25_scores_are_normalized_to_the_query_maximum(self):
        retriever = SparseRetriever()
        retriever.build_index(
            [
                "Le penali SLA prevedono sanzioni per ritardi nei livelli di servizio.",
                "Una nota amministrativa descrive il calendario.",
            ],
            [
                {"document_id": 1, "doc_type": "tender"},
                {"document_id": 2, "doc_type": "reference"},
            ],
        )

        results = retriever.search("penale penali sanzione SLA", top_k=10)

        self.assertEqual(len(results), 1)
        self.assertEqual(results[0].score, 1.0)

    def test_section_titles_reject_sentence_fragments_and_infer_real_headings(self):
        self.assertIsNone(normalize_section_title(
            'Pubblica Amministrazione 2024-2026";',
            "Pubblica Amministrazione 2024-2026\";\nsegue il testo.",
        ))
        self.assertIsNone(normalize_section_title(
            "triennale per la transizione digitale",
            "triennale per la transizione digitale.",
        ))
        self.assertEqual(
            normalize_section_title(
                "frammento spurio",
                "6.10 Fase di presa in carico e subentro\nIl fornitore deve...",
            ),
            "6.10 Fase di presa in carico e subentro",
        )
        self.assertEqual(
            normalize_section_title(
                "6.10Fase di presa in carico e subentro",
                "Testo del paragrafo.",
            ),
            "6.10 Fase di presa in carico e subentro",
        )

    def test_display_metadata_excludes_extra_and_temp_source_paths(self):
        metadata = safe_search_metadata(
            {
                "document_id": 1,
                "filename": "capitolato.pdf",
                "source_file": "/tmp/tender-1.pdf",
                "source_document_ref": "/tmp/tender-1.pdf",
                "extra": {"opaque": "value"},
                "section_title": "A titolo non esaustivo si elencano le principali attività richieste:",
                "page_number": 12,
            },
            "6.10 Fase di presa in carico e subentro\nTesto del paragrafo.",
        )

        self.assertEqual(metadata["filename"], "capitolato.pdf")
        self.assertEqual(metadata["section_title"], "6.10 Fase di presa in carico e subentro")
        self.assertEqual(metadata["page_number"], 12)
        self.assertNotIn("source_file", metadata)
        self.assertNotIn("source_document_ref", metadata)
        self.assertNotIn("extra", metadata)
        self.assertNotIn("/tmp", str(metadata))


if __name__ == "__main__":
    unittest.main()
