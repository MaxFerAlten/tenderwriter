import asyncio
import hashlib
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.services.graphfy_document_enrichment import (
    GraphfyExecutionError,
    build_graphfy_object_name,
    compute_graph_json_stats,
    import_graph_json_into_neo4j,
    prepare_document_corpus,
    run_graphify_cli,
    upload_graph_json_to_minio,
)


def test_build_graphfy_object_name_is_document_and_run_scoped() -> None:
    assert build_graphfy_object_name(tender_id=42, document_id=123, run_id=9) == (
        "graphfy/tenders/42/documents/123/runs/9/graph.json"
    )


def test_prepare_document_corpus_uses_existing_chunks(tmp_path: Path) -> None:
    document = SimpleNamespace(
        id=123,
        filename="capitolato.pdf",
        chunks=[
            SimpleNamespace(chunk_index=2, section_title="B", text="Secondo blocco"),
            SimpleNamespace(chunk_index=1, section_title="A", text="Primo blocco"),
        ],
        storage_bucket=None,
        storage_object_name=None,
    )

    source_path = prepare_document_corpus(document, tmp_path)

    assert source_path == tmp_path / "source.md"
    content = source_path.read_text(encoding="utf-8")
    assert "# capitolato.pdf" in content
    assert "## A" in content
    assert content.index("Primo blocco") < content.index("Secondo blocco")


def test_compute_graph_json_stats_validates_nodes_and_links(tmp_path: Path) -> None:
    graph_path = tmp_path / "graph.json"
    graph_path.write_text(
        '{"nodes":[{"id":"a"},{"id":"b"}],"links":[{"source":"a","target":"b"}]}',
        encoding="utf-8",
    )

    stats = compute_graph_json_stats(graph_path)

    assert stats["node_count"] == 2
    assert stats["edge_count"] == 1
    assert stats["sha256"] == hashlib.sha256(graph_path.read_bytes()).hexdigest()


def test_compute_graph_json_stats_rejects_missing_output(tmp_path: Path) -> None:
    with pytest.raises(GraphfyExecutionError, match="graph.json was not created"):
        compute_graph_json_stats(tmp_path / "missing.json")


def test_run_graphify_cli_finds_graph_json_created_under_work_dir(tmp_path: Path) -> None:
    def fake_runner(command, cwd, timeout, capture_output, text, check):
        out_dir = Path(cwd) / "graphify-out"
        out_dir.mkdir()
        (out_dir / "graph.json").write_text('{"nodes":[],"links":[]}', encoding="utf-8")
        return SimpleNamespace(stdout="ok", stderr="", returncode=0)

    graph_path = run_graphify_cli(tmp_path / "corpus", tmp_path, runner=fake_runner)

    assert graph_path == tmp_path / "graphify-out" / "graph.json"


def test_upload_graph_json_to_minio_uses_json_content_type(tmp_path: Path) -> None:
    graph_path = tmp_path / "graph.json"
    graph_path.write_text('{"nodes":[],"links":[]}', encoding="utf-8")
    client = SimpleNamespace(put_object=AsyncMock())

    asyncio.run(
        upload_graph_json_to_minio(
            minio_client=client,
            bucket="documents",
            object_name="graphfy/tenders/42/documents/123/runs/9/graph.json",
            graph_path=graph_path,
        )
    )

    client.put_object.assert_awaited_once()
    _, kwargs = client.put_object.await_args
    assert kwargs["bucket_name"] == "documents"
    assert kwargs["object_name"].endswith("/graph.json")
    assert kwargs["content_type"] == "application/json"


def test_import_graph_json_into_neo4j_reuses_existing_payload_builder(tmp_path: Path) -> None:
    graph_path = tmp_path / "graph.json"
    graph_path.write_text(
        """
        {
          "nodes": [
            {"id": "a", "label": "SLA", "source_file": "source.md", "source_location": "L1"},
            {"id": "b", "label": "Penali", "source_file": "source.md", "source_location": "L2"}
          ],
          "links": [
            {"source": "a", "target": "b", "relation": "impacts", "confidence": "EXTRACTED", "confidence_score": 1.0}
          ]
        }
        """,
        encoding="utf-8",
    )
    graph = SimpleNamespace(upsert_graphify_relation=AsyncMock())

    imported = asyncio.run(
        import_graph_json_into_neo4j(
            graph_path,
            graph=graph,
            tender_id=42,
            document_id=123,
            source_document_ref="capitolato.pdf",
        )
    )

    assert imported == 1
    graph.upsert_graphify_relation.assert_awaited_once()
