"""Document-scoped Graphfy execution helpers."""

from __future__ import annotations

import hashlib
import inspect
import json
import subprocess
from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Any

from app.services.graphify_enrichment import build_graphify_enrichment_payload


class GraphfyExecutionError(RuntimeError):
    """Raised when document Graphfy execution cannot continue."""


def build_graphfy_object_name(*, tender_id: int, document_id: int, run_id: int) -> str:
    """Build the deterministic object-storage path for a run graph."""

    return f"graphfy/tenders/{tender_id}/documents/{document_id}/runs/{run_id}/graph.json"


def _as_text(value: Any) -> str:
    return " ".join(str(value or "").split())


def _chunk_sort_key(chunk_with_position: tuple[int, Any]) -> tuple[int, int]:
    position, chunk = chunk_with_position
    try:
        chunk_index = int(getattr(chunk, "chunk_index", 0) or 0)
    except (TypeError, ValueError):
        chunk_index = 0
    return chunk_index, position


def _source_title(document: Any) -> str:
    filename = _as_text(getattr(document, "filename", None))
    if filename:
        return filename
    document_id = _as_text(getattr(document, "id", None))
    return f"document-{document_id}" if document_id else "document"


def _write_source_markdown(
    corpus_dir: Path,
    *,
    title: str,
    blocks: Iterable[tuple[str | None, str]],
) -> Path:
    corpus_dir.mkdir(parents=True, exist_ok=True)
    source_path = corpus_dir / "source.md"

    lines = [f"# {title}", ""]
    has_text = False
    previous_section: str | None = None

    for raw_section, raw_text in blocks:
        text = str(raw_text or "").strip()
        if not text:
            continue

        section = _as_text(raw_section) or None
        if section and section != previous_section:
            lines.extend([f"## {section}", ""])
            previous_section = section

        lines.extend([text, ""])
        has_text = True

    if not has_text:
        raise GraphfyExecutionError("Document corpus has no text to process.")

    source_path.write_text("\n".join(lines).rstrip() + "\n", encoding="utf-8")
    return source_path


def prepare_document_corpus(document: Any, corpus_dir: str | Path) -> Path:
    """Write ``source.md`` from existing document chunks sorted by chunk index."""

    chunks = list(getattr(document, "chunks", None) or [])
    ordered_chunks = [
        chunk for _position, chunk in sorted(enumerate(chunks), key=_chunk_sort_key)
    ]
    blocks = (
        (
            getattr(chunk, "section_title", None),
            getattr(chunk, "text", ""),
        )
        for chunk in ordered_chunks
    )
    return _write_source_markdown(
        Path(corpus_dir),
        title=_source_title(document),
        blocks=blocks,
    )


def _download_target_path(document: Any, download_dir: Path) -> Path:
    filename = _as_text(getattr(document, "filename", None))
    if not filename:
        filename = Path(str(getattr(document, "storage_object_name", "source"))).name
    else:
        filename = Path(filename).name
    return download_dir / (filename or "source")


def _parsed_blocks(parsed_elements: Iterable[Any]) -> list[tuple[str | None, str]]:
    blocks: list[tuple[str | None, str]] = []
    for element in parsed_elements:
        if isinstance(element, Mapping):
            text = element.get("text", "")
            metadata = element.get("metadata") or {}
            section = metadata.get("section") if isinstance(metadata, Mapping) else None
        else:
            text = getattr(element, "text", "")
            metadata = getattr(element, "metadata", None)
            section = getattr(metadata, "section", None)
        blocks.append((section, str(text or "")))
    return blocks


async def prepare_document_corpus_from_minio(
    document: Any,
    corpus_dir: str | Path,
    *,
    minio_client: Any,
    download_dir: str | Path,
) -> Path:
    """Download and parse the original document, then write a Graphfy corpus."""

    bucket = _as_text(getattr(document, "storage_bucket", None))
    object_name = _as_text(getattr(document, "storage_object_name", None))
    if not bucket or not object_name:
        raise GraphfyExecutionError("Document has no storage object to parse for Graphfy.")

    target_dir = Path(download_dir)
    target_dir.mkdir(parents=True, exist_ok=True)
    local_path = _download_target_path(document, target_dir)

    download_result = minio_client.fget_object(bucket, object_name, str(local_path))
    if inspect.isawaitable(download_result):
        await download_result

    from app.ingestion.pipeline import IngestionPipeline

    parsed_elements = IngestionPipeline(None)._parse_document(str(local_path))
    blocks = _parsed_blocks(parsed_elements)
    if not any(text.strip() for _section, text in blocks):
        raise GraphfyExecutionError("Parsed source document has no text to process.")

    return _write_source_markdown(
        Path(corpus_dir),
        title=_source_title(document),
        blocks=blocks,
    )


def run_graphify_cli(
    corpus_dir: str | Path,
    work_dir: str | Path,
    *,
    timeout: int = 900,
    runner=subprocess.run,
) -> Path:
    """Run the Graphify CLI and return the generated ``graph.json`` path."""

    corpus_path = Path(corpus_dir).expanduser().resolve()
    work_path = Path(work_dir).expanduser().resolve()
    work_path.mkdir(parents=True, exist_ok=True)

    command = ["graphify", str(corpus_path), "--no-viz"]
    try:
        result = runner(
            command,
            cwd=work_path,
            timeout=timeout,
            capture_output=True,
            text=True,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise GraphfyExecutionError(f"Graphify CLI timed out after {timeout} seconds.") from exc
    except OSError as exc:
        raise GraphfyExecutionError(f"Graphify CLI could not be started: {exc}") from exc

    if getattr(result, "returncode", 0) != 0:
        stderr = _as_text(getattr(result, "stderr", ""))
        stdout = _as_text(getattr(result, "stdout", ""))
        detail = stderr or stdout or f"exit code {result.returncode}"
        raise GraphfyExecutionError(f"Graphify CLI failed: {detail}")

    for candidate in (
        work_path / "graphify-out" / "graph.json",
        corpus_path / "graphify-out" / "graph.json",
    ):
        if candidate.exists():
            return candidate

    raise GraphfyExecutionError("Graphify CLI completed but graph.json was not created.")


def compute_graph_json_stats(graph_path: str | Path) -> dict[str, Any]:
    """Validate Graphify JSON output and return storage/import statistics."""

    path = Path(graph_path)
    if not path.exists():
        raise GraphfyExecutionError("graph.json was not created.")

    raw = path.read_bytes()
    try:
        payload = json.loads(raw.decode("utf-8"))
    except json.JSONDecodeError as exc:
        raise GraphfyExecutionError("graph.json is not valid JSON.") from exc

    if not isinstance(payload, Mapping):
        raise GraphfyExecutionError("graph.json must contain an object payload.")

    nodes = payload.get("nodes")
    if not isinstance(nodes, list):
        raise GraphfyExecutionError("graph.json must contain list field 'nodes'.")

    edge_field = "links" if "links" in payload else "edges"
    edges = payload.get(edge_field)
    if not isinstance(edges, list):
        raise GraphfyExecutionError("graph.json must contain list field 'links' or 'edges'.")

    node_ids: set[str] = set()
    for index, node in enumerate(nodes):
        if not isinstance(node, Mapping):
            raise GraphfyExecutionError(f"node at index {index} must be an object.")
        node_id = _as_text(node.get("id"))
        if not node_id:
            raise GraphfyExecutionError(
                f"node at index {index} must include a non-empty 'id'."
            )
        node_ids.add(node_id)

    for index, edge in enumerate(edges):
        if not isinstance(edge, Mapping):
            raise GraphfyExecutionError(f"edge at index {index} must be an object.")
        source = _as_text(edge.get("source"))
        target = _as_text(edge.get("target"))
        if not source or not target:
            raise GraphfyExecutionError(
                f"edge at index {index} must include non-empty 'source' and 'target'."
            )
        if source not in node_ids:
            raise GraphfyExecutionError(
                f"edge at index {index} references unknown source '{source}'."
            )
        if target not in node_ids:
            raise GraphfyExecutionError(
                f"edge at index {index} references unknown target '{target}'."
            )
        if source == target:
            raise GraphfyExecutionError(
                f"edge at index {index} must reference distinct source and target nodes."
            )

    return {
        "node_count": len(nodes),
        "edge_count": len(edges),
        "sha256": hashlib.sha256(raw).hexdigest(),
        "size_bytes": len(raw),
    }


async def upload_graph_json_to_minio(
    *,
    minio_client: Any,
    bucket: str,
    object_name: str,
    graph_path: str | Path,
) -> Any:
    """Upload ``graph.json`` to MinIO with JSON content metadata."""

    path = Path(graph_path)
    with path.open("rb") as graph_file:
        result = minio_client.put_object(
            bucket_name=bucket,
            object_name=object_name,
            data=graph_file,
            length=path.stat().st_size,
            content_type="application/json",
        )
        if inspect.isawaitable(result):
            return await result
        return result


async def import_graph_json_into_neo4j(
    graph_path: str | Path,
    *,
    graph: Any,
    tender_id: int | None = None,
    document_id: int | None = None,
    source_document_ref: str | None = None,
) -> int:
    """Import Graphify ``graph.json`` through the shared enrichment payload builder."""

    payload = build_graphify_enrichment_payload(
        graph_path,
        tender_id=tender_id,
        document_id=document_id,
        source_document_ref=source_document_ref,
    )
    return await payload.import_into(graph)


__all__ = [
    "GraphfyExecutionError",
    "build_graphfy_object_name",
    "prepare_document_corpus",
    "prepare_document_corpus_from_minio",
    "run_graphify_cli",
    "compute_graph_json_stats",
    "upload_graph_json_to_minio",
    "import_graph_json_into_neo4j",
]
