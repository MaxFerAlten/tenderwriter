from pathlib import Path

from app.rag.graphify_adapter import (
    GraphifyConfidence,
    GraphifyRelationPolicy,
    load_graphify_graph,
    map_graphify_link,
)


def test_load_graphify_graph_accepts_links_key(tmp_path: Path) -> None:
    graph_path = tmp_path / "graph.json"
    graph_path.write_text(
        """
        {
          "nodes": [
            {
              "id": "req_iso",
              "label": "Certificazione ISO 27001",
              "source_file": "capitolato.md",
              "source_location": "L36",
              "community": 7
            },
            {
              "id": "sla_penali",
              "label": "SLA e penali",
              "source_file": "capitolato.md",
              "source_location": "L42",
              "community": 7
            }
          ],
          "links": [
            {
              "source": "req_iso",
              "target": "sla_penali",
              "relation": "impacts",
              "confidence": "INFERRED",
              "confidence_score": 0.91,
              "source_file": "capitolato.md",
              "source_location": "L42"
            }
          ],
          "hyperedges": []
        }
        """,
        encoding="utf-8",
    )

    graph = load_graphify_graph(graph_path)

    assert graph.nodes["req_iso"].label == "Certificazione ISO 27001"
    assert len(graph.links) == 1
    assert graph.links[0].confidence == GraphifyConfidence.INFERRED


def test_map_graphify_link_keeps_only_useful_relations(tmp_path: Path) -> None:
    graph_path = tmp_path / "graph.json"
    graph_path.write_text(
        """
        {
          "nodes": [
            {"id": "a", "label": "Requisito SLA", "source_file": "capitolato.md", "source_location": "L10"},
            {"id": "b", "label": "Penali", "source_file": "capitolato.md", "source_location": "L20"}
          ],
          "links": [
            {
              "source": "a",
              "target": "b",
              "relation": "impacts",
              "confidence": "INFERRED",
              "confidence_score": 0.86,
              "source_file": "capitolato.md",
              "source_location": "L20"
            }
          ]
        }
        """,
        encoding="utf-8",
    )
    graph = load_graphify_graph(graph_path)

    mapped = map_graphify_link(
        graph.links[0],
        graph.nodes,
        GraphifyRelationPolicy(active_inferred_threshold=0.85, allow_ambiguous_review=True),
    )

    assert mapped is not None
    assert mapped.relation_type == "IMPACTS"
    assert mapped.review_state == "active"
    assert mapped.confidence_score == 0.86
    assert mapped.source_label == "Requisito SLA"
    assert mapped.target_label == "Penali"


def test_map_graphify_link_routes_ambiguous_to_review(tmp_path: Path) -> None:
    graph_path = tmp_path / "graph.json"
    graph_path.write_text(
        """
        {
          "nodes": [
            {"id": "a", "label": "Documento A", "source_file": "a.md", "source_location": "L1"},
            {"id": "b", "label": "Documento B", "source_file": "b.md", "source_location": "L2"}
          ],
          "links": [
            {
              "source": "a",
              "target": "b",
              "relation": "relates",
              "confidence": "AMBIGUOUS",
              "confidence_score": 0.2
            }
          ]
        }
        """,
        encoding="utf-8",
    )
    graph = load_graphify_graph(graph_path)

    mapped = map_graphify_link(
        graph.links[0],
        graph.nodes,
        GraphifyRelationPolicy(active_inferred_threshold=0.85, allow_ambiguous_review=True),
    )

    assert mapped is not None
    assert mapped.review_state == "review"
    assert mapped.active_for_retrieval is False
