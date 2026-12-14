"""Tests certifying the Graphify enrichment upgrade for AI search.

The enrichment pipeline turns each ingested document into ``GraphifyConcept``
nodes and ``GRAPHIFY_RELATION`` relations in Neo4j. These tests certify the
concrete retrieval improvements:

1. A stored relation becomes a retrievable search result with provenance
   (source document/file/location) and a confidence-derived score.
2. Every relation is assigned a coverage slot that feeds the inference
   facets (sla_penalties, certifications, documents, amounts, ...).
3. Graph-oriented facets explicitly prefer the graphify retrieval channel.
4. The query-time quality gate hides relations that are not active.

Integration tests talk to the real Neo4j (credentials from the repo .env)
and skip when the database is unreachable.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from app.config import settings
from app.rag.graph_retriever import GraphRetriever
from app.rag.inference_facets import _preferred_retrievers_for_facet

_UNIQUE_TOKEN = "zzticketgraphifyupgrade"


def _relation_payload(**overrides) -> dict:
    payload = {
        "source_id": f"{_UNIQUE_TOKEN}-source",
        "target_id": f"{_UNIQUE_TOKEN}-target",
        "source_label": f"{_UNIQUE_TOKEN} requisito",
        "target_label": "clausola satellite",
        "relation_type": "SATISFIES",
        "tender_id": None,
        "document_id": None,
        "source_document_ref": "supercazzola_draft.pdf",
        "source_file": "supercazzola_draft.pdf",
        "source_location": "p.4",
        "confidence": 0.97,
        "confidence_score": 0.97,
        "review_state": "active",
        "active_for_retrieval": True,
        "metadata": {"note": "test"},
    }
    payload.update(overrides)
    return payload


# --- pure unit tests --------------------------------------------------------


def test_coverage_slot_maps_relation_semantics():
    slot = GraphRetriever._graphify_relation_coverage_slot
    assert slot("CLX", "SATISFIES", "penali e SLA") == "sla_penalties"
    assert slot("Certificato", "RELATED_TO", "ISO 9001") == "certifications"
    assert slot("Documento", "MENTIONS", "DGUE") == "documents"
    assert slot("Canone", "RELATED_TO", "euro") == "amounts"
    assert slot("Durata", "RELATED_TO", "mesi") == "duration"
    assert slot("Scadenza", "RELATED_TO", "termine") == "deadlines"
    assert slot("Requisito X", "SATISFIES", "Clausola Y") == "requirements"


def test_relation_result_carries_provenance_and_confidence_score():
    retriever = GraphRetriever()
    result = retriever._build_graphify_relation_result(
        {
            "id": "s1",
            "label": "Requisito X",
            "tender_id": 7,
            "document_id": 3,
            "source_document_ref": "banda.pdf",
            "source_file": "banda.pdf",
            "source_location": "p.4",
        },
        {
            "relation_type": "SATISFIES",
            "confidence": 0.95,
            "confidence_score": 0.95,
            "review_state": "active",
            "active_for_retrieval": True,
            "metadata_json": "{}",
        },
        {"id": "t1", "label": "Clausola Y"},
    )
    assert result is not None
    assert "Graphify relation: Requisito X --SATISFIES--> Clausola Y" in result.text
    assert result.metadata["source"] == "graphify"
    assert result.metadata["entity_type"] == "GraphifyRelation"
    assert result.metadata["relation_type"] == "SATISFIES"
    assert result.metadata["coverage_slot"] == "requirements"
    assert result.metadata["has_provenance"] is True
    assert result.metadata["tender_id"] == 7
    assert result.metadata["source_location"] == "p.4"
    assert result.score == pytest.approx(0.75 + 0.95 * 0.2)
    assert result.relationships[0]["type"] == "SATISFIES"


def test_certification_relation_gets_certifications_slot():
    retriever = GraphRetriever()
    result = retriever._build_graphify_relation_result(
        {"id": "s1", "label": "Impresa Alpha"},
        {"relation_type": "RELATED_TO", "confidence_score": 0.9, "metadata_json": "{}"},
        {"id": "t1", "label": "Certificazione ISO 9001"},
    )
    assert result is not None
    assert result.metadata["coverage_slot"] == "certifications"


def test_incomplete_relation_is_dropped():
    retriever = GraphRetriever()
    assert retriever._build_graphify_relation_result(None, {}, {}) is None
    assert retriever._build_graphify_relation_result({"id": "s"}, {"relation_type": "X"}, {}) is None


def test_graph_facets_prefer_the_graphify_channel():
    graph_facets = ("certifications", "documents", "platform", "scoring", "sla_penalties")
    for facet_key in graph_facets:
        assert _preferred_retrievers_for_facet(facet_key) == (
            "graph",
            "graphify",
            "dense",
            "sparse",
        )
    assert "graphify" not in _preferred_retrievers_for_facet("amounts")


# --- integration: real Neo4j -------------------------------------------------


def _neo4j_credentials() -> dict[str, str]:
    env_file = Path(__file__).resolve().parents[2] / ".env"
    creds: dict[str, str] = {}
    if env_file.is_file():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            key, sep, value = line.partition("=")
            if sep and key.strip().startswith("NEO4J_"):
                creds[key.strip()] = value.strip()
    return creds


async def test_graphify_relation_roundtrip_and_quality_gate(monkeypatch):
    creds = _neo4j_credentials()
    password = creds.get("NEO4J_PASSWORD")
    if not password:
        pytest.skip("No real NEO4J_PASSWORD in repo .env")
    # The compose-internal hostname is not resolvable from the host; map it.
    uri = creds.get("NEO4J_URI", "bolt://localhost:7687").replace("//neo4j:", "//localhost:")
    monkeypatch.setattr(settings, "neo4j_uri", uri)
    monkeypatch.setattr(settings, "neo4j_user", creds.get("NEO4J_USER", "neo4j"))
    monkeypatch.setattr(settings, "neo4j_password", password)

    retriever = GraphRetriever()
    try:
        await retriever.initialize()
    except Exception as exc:  # environment dependent
        pytest.skip(f"Neo4j not reachable: {exc}")

    try:
        await retriever.upsert_graphify_relation(_relation_payload())
        results = await retriever._search_graphify_relations(_UNIQUE_TOKEN, 10, None)
        matching = [r for r in results if _UNIQUE_TOKEN in r.text.casefold()]
        assert matching, "active graphify relation was not retrieved"
        result = matching[0]
        assert result.metadata["source"] == "graphify"
        assert result.metadata["has_provenance"] is True
        assert result.metadata["coverage_slot"] == "requirements"
        assert result.score > 0.75

        # Quality gate: an inactive relation must disappear from retrieval.
        await retriever.upsert_graphify_relation(_relation_payload(active_for_retrieval=False))
        results_after = await retriever._search_graphify_relations(_UNIQUE_TOKEN, 10, None)
        assert not [r for r in results_after if _UNIQUE_TOKEN in r.text.casefold()]
    finally:
        async with retriever._driver.session() as session:
            await session.run(
                "MATCH (c:GraphifyConcept) WHERE c.id STARTS WITH $prefix DETACH DELETE c",
                {"prefix": _UNIQUE_TOKEN},
            )
        await retriever.shutdown()