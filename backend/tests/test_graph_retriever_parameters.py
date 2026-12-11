from __future__ import annotations

import unittest

from app.rag.graph_retriever import GraphRetriever


class _Cursor:
    async def data(self):
        return []


class _Session:
    def __init__(self):
        self.calls: list[tuple[str, dict | None, dict]] = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return None

    async def run(self, query, parameters=None, **kwargs):
        self.calls.append((query, parameters, kwargs))
        return _Cursor()


class _Driver:
    def __init__(self):
        self.sessions: list[_Session] = []

    def session(self):
        session = _Session()
        self.sessions.append(session)
        return session


class GraphRetrieverParameterTests(unittest.IsolatedAsyncioTestCase):
    async def test_global_project_and_team_search_bind_query_and_top_k(self):
        retriever = GraphRetriever()
        driver = _Driver()
        retriever._driver = driver

        await retriever.search("ISO certification", top_k=7)

        calls = [call for session in driver.sessions for call in session.calls]
        self.assertEqual(len(calls), 3)
        entity_calls = [
            call
            for call in calls
            if "MATCH (p:Project)" in call[0] or "MATCH (t:TeamMember)" in call[0]
        ]
        self.assertEqual(len(entity_calls), 2)
        for _cypher, parameters, kwargs in entity_calls:
            self.assertEqual(parameters, {"query": "ISO certification", "top_k": 7})
            self.assertEqual(kwargs, {})
        member_query = next(query for query, _, _ in entity_calls if "MATCH (t:TeamMember)" in query)
        self.assertIn("any(kw IN keywords WHERE", member_query)
        self.assertNotIn("any(kw IN $keywords WHERE", member_query)

        requirement_query, requirement_params, requirement_kwargs = next(
            call for call in calls if "MATCH (r:Requirement)" in call[0]
        )
        self.assertEqual(requirement_params["limit"], 7)
        self.assertIsNone(requirement_params["tender_id"])
        self.assertIn("certification", requirement_params["keywords"])
        self.assertEqual(requirement_kwargs, {})

    async def test_requirement_search_binds_keywords_limit_and_tender_filter(self):
        retriever = GraphRetriever()
        driver = _Driver()
        retriever._driver = driver

        await retriever._search_requirements(
            "qualification",
            5,
            {"tender_id": 42},
        )

        call = driver.sessions[0].calls[0]
        self.assertEqual(
            call[1],
            {
                "keywords": ["qualification"],
                "limit": 5,
                "tender_id": "42",
            },
        )
        self.assertEqual(call[2], {})


if __name__ == "__main__":
    unittest.main()
