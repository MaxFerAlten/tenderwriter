from __future__ import annotations

import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

from app.rag.copilot_lexical import merge_ranked_lexical_results, parse_keyword_expansion
from app.rag.engine import HybridRAGEngine, QueryMode, RAGQuery
from app.rag.sparse_retriever import SparseRetriever


class CopilotLexicalQualityTests(unittest.IsolatedAsyncioTestCase):
    def test_expansion_parser_accepts_only_compact_deduplicated_keywords(self):
        keywords = parse_keyword_expansion(
            '{"keywords":["livelli di servizio","SLA","penali","penali",'
            '"tempi di risposta","presa in carico","subentro","transizione",'
            '"passaggio di consegne","corrispettivi","reperibilità","monitoraggio"]}'
        )

        self.assertEqual(len(keywords), 11)
        self.assertIn("SLA", keywords)
        self.assertEqual(sum(1 for keyword in keywords if keyword == "penali"), 1)

    def test_keyword_expansion_parser_rejects_non_keyword_prose(self):
        self.assertEqual(parse_keyword_expansion("Mi dispiace, non posso aiutare."), [])

    def test_merging_query_variants_combines_relevant_chunks_and_bounds_scores(self):
        from types import SimpleNamespace

        original = [
            SimpleNamespace(
                text="Paragrafo SLA",
                score=1.0,
                metadata={"document_key": "tender:1", "chunk_index": 1},
                chunk_index=1,
            ),
        ]
        expanded = [
            SimpleNamespace(
                text="Paragrafo SLA",
                score=0.8,
                metadata={"document_key": "tender:1", "chunk_index": 1},
                chunk_index=1,
            ),
            SimpleNamespace(
                text="Paragrafo penali",
                score=1.0,
                metadata={"document_key": "tender:1", "chunk_index": 2},
                chunk_index=2,
            ),
        ]

        merged = merge_ranked_lexical_results([original, expanded], query_weights=[1.0, 0.85])

        self.assertEqual(len(merged), 2)
        self.assertEqual(merged[0]["text"], "Paragrafo SLA")
        self.assertGreater(merged[0]["score"], 0.85)
        self.assertLessEqual(max(item["score"] for item in merged), 1.0)
        self.assertEqual(merged[1]["metadata"]["retrieval_mode"], "lexical_only")

    def test_copilot_search_keeps_fifteen_final_sources_and_thirty_candidates(self):
        engine = HybridRAGEngine()
        query = RAGQuery(
            text="Riassumi il contenuto del capitolato",
            mode=QueryMode.QA,
            top_k=5,
            route_key="global",
            external_target_provider="copilot",
        )

        self.assertEqual(engine._effective_final_top_k(query), 15)
        self.assertEqual(engine._effective_retrieval_top_k(query), 30)

    def test_lexical_mmr_prefers_distinct_sections_when_relevant(self):
        engine = HybridRAGEngine()
        engine.sparse_retriever = SparseRetriever()
        candidates = [
            {
                "text": "Il servizio deve rispettare lo SLA di risposta.",
                "score": 1.0,
                "metadata": {
                    "document_key": "tender:1",
                    "section_title": "3.1 SLA",
                    "page_number": 10,
                },
            },
            {
                "text": "Lo SLA stabilisce tempi di risposta e disponibilità.",
                "score": 0.96,
                "metadata": {
                    "document_key": "tender:1",
                    "section_title": "3.1 SLA",
                    "page_number": 10,
                },
            },
            {
                "text": "Le penali si applicano in caso di disservizio.",
                "score": 0.72,
                "metadata": {
                    "document_key": "tender:1",
                    "section_title": "8.3 Penali",
                    "page_number": 38,
                },
            },
        ]

        selected = engine._select_copilot_lexical_context_items(candidates, top_k=2)

        self.assertEqual(len(selected), 2)
        self.assertEqual(
            {item["metadata"]["section_title"] for item in selected},
            {"3.1 SLA", "8.3 Penali"},
        )

    def test_document_overview_map_spans_early_and_late_sections(self):
        engine = HybridRAGEngine()
        engine.sparse_retriever = SparseRetriever()
        texts = [
            f"{index}. Sezione {index}\nApertura sul tema {index} del capitolato."
            for index in range(20)
        ]
        metadata = [
            {
                "document_key": "tender:1",
                "document_id": 1,
                "doc_type": "tender",
                "chunk_index": index,
                "page_number": index + 1,
                "section_title": f"{index}. Sezione {index}",
                "filename": "capitolato.pdf",
            }
            for index in range(20)
        ]
        engine.sparse_retriever.build_index(texts, metadata)

        overview = engine._build_copilot_document_overview_map([{
            "text": texts[9],
            "score": 1.0,
            "metadata": metadata[9],
        }])

        self.assertIn("document_section_map", overview)
        self.assertIn("p. 1", overview)
        self.assertIn("p. 20", overview)
        self.assertIn("capitolato.pdf", overview)

    def test_summary_queries_are_classified_for_document_map_retrieval(self):
        engine = HybridRAGEngine()
        self.assertTrue(engine._query_requests_broad_summary("Di cosa parla il Capitolato?"))
        self.assertTrue(engine._query_requests_broad_summary("Riassumi i contenuti del Capitolato"))
        self.assertFalse(engine._query_requests_broad_summary("Quali penali si applicano agli SLA?"))

    def test_section_map_samples_first_section_chunks_across_the_document(self):
        sparse = SparseRetriever()
        texts = [f"Testo iniziale della sezione {index} con dettagli." for index in range(10)]
        metadata = [
            {
                "document_key": "tender:1",
                "document_id": 1,
                "chunk_index": index,
                "page_number": index + 1,
                "section_title": f"{index + 1}. Sezione {index + 1}",
                "extra": {"opaque": "not for display"},
            }
            for index in range(10)
        ]
        sparse.build_index(texts, metadata)

        section_map = sparse.document_section_map("tender:1", max_sections=4)

        self.assertEqual(len(section_map), 4)
        self.assertEqual(
            [result.metadata["page_number"] for result in section_map],
            [1, 4, 7, 10],
        )
        self.assertTrue(all(result.metadata["overview_section_start"] for result in section_map))
        self.assertTrue(all("extra" not in result.metadata for result in section_map))

    async def test_copilot_expansion_returns_compact_keyword_query(self) -> None:
        engine = HybridRAGEngine()
        generator = Mock()
        generator.generate = AsyncMock(return_value=SimpleNamespace(
            text='{"keywords":["penali","sanzioni","SLA","livelli di servizio",'
                 '"tempi di intervento","disponibilità","presa in carico",'
                 '"subentro","passaggio di consegne","reperibilità"]}'
        ))
        engine._get_external_generator = Mock(return_value=generator)
        engine._copilot_session_available = AsyncMock(return_value=True)
        query = RAGQuery(
            text="Quali obblighi e penali?",
            route_key="global",
            external_target_provider="copilot",
            external_target_url="http://host.docker.internal:8091",
        )

        rewritten = await engine._rewrite_copilot_lexical_query(query)

        self.assertIsNotNone(rewritten)
        self.assertIn("passaggio di consegne", rewritten)
        self.assertLessEqual(len(rewritten.split()), 30)
        generator.generate.assert_awaited_once()

    async def test_copilot_expansion_timeout_falls_back_to_original_query(self) -> None:
        engine = HybridRAGEngine()
        generator = Mock()
        generator.generate = AsyncMock(side_effect=TimeoutError())
        engine._get_external_generator = Mock(return_value=generator)
        engine._copilot_session_available = AsyncMock(return_value=True)
        query = RAGQuery(
            text="SLA penali",
            route_key="global",
            external_target_provider="copilot",
            external_target_url="http://host.docker.internal:8091",
        )

        self.assertIsNone(await engine._rewrite_copilot_lexical_query(query))

    async def test_copilot_expansion_is_cached_for_search_and_qa_requests(self) -> None:
        engine = HybridRAGEngine()
        generator = Mock()
        generator.generate = AsyncMock(return_value=SimpleNamespace(
            text='{"keywords":["livelli di servizio","SLA","penali","tempi di risposta",'
                 '"presa in carico","subentro","passaggio di consegne","reperibilità"]}'
        ))
        engine._get_external_generator = Mock(return_value=generator)
        engine._copilot_session_available = AsyncMock(return_value=True)
        query = RAGQuery(
            text="Quali sono gli SLA?",
            route_key="global",
            external_target_provider="copilot",
            external_target_url="http://host.docker.internal:8091",
        )

        first = await engine._rewrite_copilot_lexical_query(query)
        second = await engine._rewrite_copilot_lexical_query(query)

        self.assertEqual(first, second)
        generator.generate.assert_awaited_once()

    async def test_query_expansion_skips_inactive_session_and_falls_back_to_original(self) -> None:
        engine = HybridRAGEngine()
        engine._copilot_session_available = AsyncMock(return_value=False)
        engine._get_external_generator = Mock(side_effect=AssertionError("inactive session must not be queried"))
        query = RAGQuery(
            text="SLA e penali",
            route_key="global",
            external_target_provider="copilot",
            external_target_url="http://host.docker.internal:8091",
        )

        self.assertIsNone(await engine._rewrite_copilot_lexical_query(query))
        engine._copilot_session_available.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()
