"""Stricter defaults for Graphify confidence and review states."""

from __future__ import annotations

from app.rag.graphify_adapter import (
    GraphifyConfidence,
    GraphifyLink,
    GraphifyNode,
    GraphifyRelationPolicy,
    map_graphify_link,
)


def _link(confidence: GraphifyConfidence, score: float) -> GraphifyLink:
    return GraphifyLink(
        source="a",
        target="b",
        relation="impacts",
        confidence=confidence,
        confidence_score=score,
    )


def _nodes() -> dict[str, GraphifyNode]:
    return {
        "a": GraphifyNode(id="a", label="A"),
        "b": GraphifyNode(id="b", label="B"),
    }


def test_default_threshold_for_inferred_is_strict() -> None:
    policy = GraphifyRelationPolicy()
    assert policy.active_inferred_threshold == 0.92
    assert policy.allow_ambiguous_review is False


def test_inferred_below_strict_threshold_is_not_active() -> None:
    policy = GraphifyRelationPolicy()
    mapped = map_graphify_link(_link(GraphifyConfidence.INFERRED, 0.90), _nodes(), policy)
    assert mapped is not None
    assert mapped.active_for_retrieval is False
    assert mapped.review_state == "review"


def test_inferred_at_or_above_strict_threshold_is_active() -> None:
    policy = GraphifyRelationPolicy()
    mapped = map_graphify_link(_link(GraphifyConfidence.INFERRED, 0.92), _nodes(), policy)
    assert mapped is not None
    assert mapped.active_for_retrieval is True
    assert mapped.review_state == "active"


def test_ambiguous_is_discarded_by_default() -> None:
    policy = GraphifyRelationPolicy()
    mapped = map_graphify_link(_link(GraphifyConfidence.AMBIGUOUS, 0.5), _nodes(), policy)
    assert mapped is None
