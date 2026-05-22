import asyncio
import hashlib
import inspect
import json
import sys
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import AsyncMock

import pytest

import app.tasks as tasks
from app.services.graphfy_document_enrichment import (
    GraphfyExecutionError,
    build_graphfy_object_name,
    compute_graph_json_stats,
    import_graph_json_into_neo4j,
    prepare_document_corpus,
    prepare_document_corpus_from_minio,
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


def test_compute_graph_json_stats_accepts_edges_key(tmp_path: Path) -> None:
    graph_path = tmp_path / "graph.json"
    graph_path.write_text(
        '{"nodes":[{"id":"a"},{"id":"b"}],"edges":[{"source":"a","target":"b"}]}',
        encoding="utf-8",
    )

    stats = compute_graph_json_stats(graph_path)

    assert stats["node_count"] == 2
    assert stats["edge_count"] == 1


def test_compute_graph_json_stats_prefers_links_over_edges(tmp_path: Path) -> None:
    graph_path = tmp_path / "graph.json"
    graph_path.write_text(
        """
        {
          "nodes": [{"id": "a"}, {"id": "b"}, {"id": "c"}],
          "links": [{"source": "a", "target": "b"}],
          "edges": [
            {"source": "a", "target": "b"},
            {"source": "b", "target": "c"}
          ]
        }
        """,
        encoding="utf-8",
    )

    stats = compute_graph_json_stats(graph_path)

    assert stats["edge_count"] == 1


@pytest.mark.parametrize(
    ("payload", "message"),
    [
        (
            {"nodes": [{"label": "missing id"}], "links": []},
            "node at index 0 must include a non-empty 'id'",
        ),
        (
            {"nodes": ["not a node"], "links": []},
            "node at index 0 must be an object",
        ),
        (
            {"nodes": [{"id": "a"}], "links": ["not an edge"]},
            "edge at index 0 must be an object",
        ),
        (
            {"nodes": [{"id": "a"}], "links": [{"source": "a"}]},
            "edge at index 0 must include non-empty 'source' and 'target'",
        ),
        (
            {"nodes": [{"id": "a"}], "links": [{"source": "a", "target": "b"}]},
            "edge at index 0 references unknown target 'b'",
        ),
        (
            {"nodes": [{"id": "a"}], "links": [{"source": "a", "target": "a"}]},
            "edge at index 0 must reference distinct source and target nodes",
        ),
    ],
)
def test_compute_graph_json_stats_rejects_invalid_nodes_and_edges(
    tmp_path: Path,
    payload: dict[str, object],
    message: str,
) -> None:
    graph_path = tmp_path / "graph.json"
    graph_path.write_text(json.dumps(payload), encoding="utf-8")

    with pytest.raises(GraphfyExecutionError) as exc_info:
        compute_graph_json_stats(graph_path)

    assert message in str(exc_info.value)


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


def test_run_graphify_cli_resolves_relative_paths_before_running(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.chdir(tmp_path)
    Path("corpus").mkdir()
    expected_corpus = (tmp_path / "corpus").resolve()
    expected_work = (tmp_path / "work").resolve()

    def fake_runner(command, cwd, timeout, capture_output, text, check):
        assert command == ["graphify", str(expected_corpus), "--no-viz"]
        assert Path(cwd) == expected_work
        out_dir = Path(cwd) / "graphify-out"
        out_dir.mkdir()
        (out_dir / "graph.json").write_text('{"nodes":[],"links":[]}', encoding="utf-8")
        return SimpleNamespace(stdout="ok", stderr="", returncode=0)

    graph_path = run_graphify_cli("corpus", "work", runner=fake_runner)

    assert graph_path == expected_work / "graphify-out" / "graph.json"


def test_prepare_document_corpus_from_minio_awaits_async_download(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fake_fget_object(bucket: str, object_name: str, target_path: str) -> None:
        assert bucket == "documents"
        assert object_name == "source.pdf"
        Path(target_path).write_bytes(b"fake pdf")

    class FakeIngestionPipeline:
        def __init__(self, _config):
            pass

        def _parse_document(self, path: str):
            assert Path(path).exists()
            return [{"text": "Parsed body", "metadata": {"section": "Scope"}}]

    fake_pipeline_module = ModuleType("app.ingestion.pipeline")
    fake_pipeline_module.IngestionPipeline = FakeIngestionPipeline
    monkeypatch.setitem(sys.modules, "app.ingestion.pipeline", fake_pipeline_module)
    document = SimpleNamespace(
        id=123,
        filename="source.pdf",
        storage_bucket="documents",
        storage_object_name="source.pdf",
    )
    client = SimpleNamespace(fget_object=AsyncMock(side_effect=fake_fget_object))

    source_path = asyncio.run(
        prepare_document_corpus_from_minio(
            document,
            tmp_path / "corpus",
            minio_client=client,
            download_dir=tmp_path / "downloads",
        )
    )

    client.fget_object.assert_awaited_once()
    assert source_path.read_text(encoding="utf-8") == (
        "# source.pdf\n\n## Scope\n\nParsed body\n"
    )


def test_upload_graph_json_to_minio_streams_file_with_json_content_type(
    tmp_path: Path,
) -> None:
    graph_path = tmp_path / "graph.json"
    graph_path.write_text('{"nodes":[],"links":[]}', encoding="utf-8")

    class RecordingMinioClient:
        def __init__(self) -> None:
            self.upload: dict[str, object] = {}

        async def put_object(
            self,
            *,
            bucket_name: str,
            object_name: str,
            data,
            length: int,
            content_type: str,
        ) -> str:
            self.upload = {
                "bucket_name": bucket_name,
                "object_name": object_name,
                "data_name": data.name,
                "data_closed": data.closed,
                "body": data.read(),
                "length": length,
                "content_type": content_type,
            }
            return "uploaded"

    client = RecordingMinioClient()

    result = asyncio.run(
        upload_graph_json_to_minio(
            minio_client=client,
            bucket="documents",
            object_name="graphfy/tenders/42/documents/123/runs/9/graph.json",
            graph_path=graph_path,
        )
    )

    assert result == "uploaded"
    assert client.upload["bucket_name"] == "documents"
    assert str(client.upload["object_name"]).endswith("/graph.json")
    assert client.upload["data_name"] == str(graph_path)
    assert client.upload["data_closed"] is False
    assert client.upload["body"] == graph_path.read_bytes()
    assert client.upload["length"] == graph_path.stat().st_size
    assert client.upload["content_type"] == "application/json"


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


def _task_source(task_name: str) -> str:
    task_object = getattr(tasks, task_name)
    sources: list[str] = []
    for candidate in (
        task_object,
        getattr(task_object, "run", None),
        getattr(task_object, "__wrapped__", None),
    ):
        if candidate is None:
            continue
        try:
            sources.append(inspect.getsource(candidate))
        except (OSError, TypeError):
            continue

    module_source = inspect.getsource(tasks)
    function_index = module_source.find(f"def {task_name}")
    if function_index >= 0:
        decorator_index = module_source.rfind("@celery_app.task", 0, function_index)
        next_task_index = module_source.find("\n@celery_app.task", function_index + 1)
        sources.append(
            module_source[
                decorator_index if decorator_index >= 0 else function_index :
                next_task_index if next_task_index >= 0 else len(module_source)
            ]
        )

    return "\n".join(sources)


def test_run_graphfy_enrichment_task_is_registered_and_updates_expected_stages() -> None:
    source = _task_source("run_graphfy_enrichment_task")

    assert "@celery_app.task" in source
    assert "GraphfyEnrichmentStatus.PREPARING_CORPUS" in source
    assert "GraphfyEnrichmentStatus.RUNNING_GRAPHFY" in source
    assert "GraphfyEnrichmentStatus.UPLOADING_MINIO" in source
    assert "GraphfyEnrichmentStatus.IMPORTING_NEO4J" in source
    assert "GraphfyEnrichmentStatus.COMPLETED" in source
    assert "GraphfyEnrichmentStatus.FAILED" in source
    assert "build_graphfy_object_name" in source
    assert "import_graph_json_into_neo4j" in source
