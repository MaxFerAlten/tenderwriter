# ruff: noqa: E402
"""Write a combined retrieval and generation quality report for Toscana RAG."""

from __future__ import annotations

import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
BACKEND_ROOT = SCRIPT_DIR.parents[1]
if str(SCRIPT_DIR) in sys.path:
    sys.path.remove(str(SCRIPT_DIR))
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

import argparse
import asyncio
import json
import os
import subprocess
from collections.abc import Mapping, Sequence
from datetime import datetime, timezone
from typing import Any

import httpx

from app.services.rag_generation_quality import (
    evaluate_generation_quality,
    retrieved_corpus_from_sources,
)
from app.services.rag_retrieval_evaluation import (
    evaluate_retrieval_baseline,
    load_retrieval_evaluation_set,
)

QUERY = "riassumi la gara della regione toscana in tutti i dettagli con 1500 parole"
SAFE_GRAPH_FUSION_WEIGHTS = {"dense": 0.45, "sparse": 0.35, "graph": 0.15}
DEFAULT_SOURCE_PAGE_ALIAS_OFFSETS = "0,-3,-4,-5"
RETRIEVAL_PROFILES: Mapping[str, dict[str, bool]] = {
    "dense_sparse": {"dense": True, "sparse": True, "graph": False},
    "graph_safe": {"dense": True, "sparse": True, "graph": True},
    "graph_only": {"dense": False, "sparse": False, "graph": True},
}


def parse_source_page_alias_offsets(value: str) -> tuple[int, ...]:
    offsets: list[int] = []
    for raw_item in str(value or "").split(","):
        item = raw_item.strip()
        if not item:
            continue
        try:
            offset = int(item)
        except ValueError as exc:
            raise ValueError(f"Invalid source page alias offset: {item!r}.") from exc
        if offset not in offsets:
            offsets.append(offset)
    if not offsets:
        raise ValueError("At least one source page alias offset is required.")
    if 0 not in offsets:
        offsets.insert(0, 0)
    return tuple(offsets)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Run the Toscana RAG Graphify quality gate and write a JSON report."
    )
    parser.add_argument(
        "--backend-url",
        default=os.environ.get("TOSCANA_BACKEND_URL", "http://localhost:8000"),
        help="Backend base URL.",
    )
    parser.add_argument(
        "--admin-user",
        default=os.environ.get("TOSCANA_ADMIN_USER", "admin@admin.com"),
        help="Admin login email.",
    )
    parser.add_argument(
        "--admin-password",
        default=os.environ.get("TOSCANA_ADMIN_PASSWORD"),
        help="Admin password, or TOSCANA_ADMIN_PASSWORD.",
    )
    parser.add_argument("--tender-id", type=int, default=None, help="Existing Toscana tender id.")
    parser.add_argument("--query", default=QUERY, help="Golden generation query.")
    parser.add_argument(
        "--evaluation-set",
        default=str(SCRIPT_DIR / "evaluation_set.json"),
        help="Path to retrieval evaluation_set.json.",
    )
    parser.add_argument(
        "--out",
        default=str(BACKEND_ROOT / "reports" / "rag-graphify-quality-gate-toscana.json"),
        help="JSON report output path.",
    )
    parser.add_argument("--top-k", type=int, default=5, help="Retrieval depth.")
    parser.add_argument("--precision-k", type=int, default=3, help="Precision@K depth.")
    parser.add_argument("--doc-type", default="tender", help="Document type filter.")
    parser.add_argument(
        "--source-page-alias-offsets",
        default=DEFAULT_SOURCE_PAGE_ALIAS_OFFSETS,
        help="Comma-separated retrieved-page offsets used for PageHit calibration.",
    )
    parser.add_argument("--timeout", type=float, default=180.0, help="HTTP timeout in seconds.")
    parser.add_argument("--json", action="store_true", help="Print the full JSON report.")
    return parser


def git_sha() -> str:
    try:
        result = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=BACKEND_ROOT,
            check=True,
            capture_output=True,
            text=True,
        )
    except (OSError, subprocess.CalledProcessError):
        return "unknown"
    return result.stdout.strip() or "unknown"


def _sources_from_response(response: Mapping[str, Any]) -> list[Mapping[str, object]]:
    sources = response.get("sources") or []
    if not isinstance(sources, Sequence) or isinstance(sources, str | bytes):
        return []
    return [source for source in sources if isinstance(source, Mapping)]


def build_quality_gate_payload(
    *,
    git_sha: str,
    backend_url: str,
    tender_id: int,
    query: str,
    retrieval_reports: Mapping[str, object],
    response: Mapping[str, Any],
) -> dict[str, object]:
    answer = str(response.get("answer") or "")
    sources = _sources_from_response(response)
    evidence_corpus = retrieved_corpus_from_sources(sources)
    generation_quality = evaluate_generation_quality(answer, evidence_corpus)

    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "git_sha": git_sha,
        "backend_url": backend_url,
        "tender_id": tender_id,
        "query": query,
        "retrieval": dict(retrieval_reports),
        "generation": {
            "answer": answer,
            "sources": [dict(source) for source in sources],
            "coverage": response.get("coverage") or {},
        },
        "generation_quality": generation_quality.as_dict(),
        "trace_id": response.get("trace_id"),
        "passed": generation_quality.passed,
    }


async def run_retrieval_lanes(args: argparse.Namespace) -> dict[str, object]:
    from app.rag.engine import HybridRAGEngine

    cases = load_retrieval_evaluation_set(args.evaluation_set)
    filters = {"doc_type": args.doc_type} if args.doc_type else None
    page_alias_offsets = parse_source_page_alias_offsets(args.source_page_alias_offsets)
    engine = HybridRAGEngine()
    reports: dict[str, object] = {}

    try:
        for name, retrievers in RETRIEVAL_PROFILES.items():
            report = await evaluate_retrieval_baseline(
                engine,
                cases,
                top_k=args.top_k,
                precision_k=args.precision_k,
                filters=filters,
                tender_id=args.tender_id,
                retrievers=retrievers,
                fusion_weights=SAFE_GRAPH_FUSION_WEIGHTS if retrievers.get("graph") else {},
                source_page_alias_offsets=page_alias_offsets,
            )
            reports[name] = report.as_dict()
    finally:
        await engine.shutdown()

    return reports


def login(backend_url: str, admin_user: str, admin_password: str | None) -> str:
    if not admin_password:
        raise RuntimeError("TOSCANA_ADMIN_PASSWORD is required for the live quality gate.")

    response = httpx.post(
        f"{backend_url.rstrip('/')}/api/auth/login",
        json={"email": admin_user, "password": admin_password},
        timeout=15,
    )
    if response.status_code != 200:
        raise RuntimeError(f"admin login failed: {response.status_code} {response.text[:200]}")

    token = response.json().get("access_token")
    if not token:
        raise RuntimeError("login response missing access_token")
    return str(token)


def resolve_tender_id(args: argparse.Namespace) -> int:
    if args.tender_id is not None:
        return int(args.tender_id)

    try:
        from tests.fixtures.toscana import seed_toscana_fixture
    except ImportError as exc:
        raise RuntimeError("Unable to import Toscana fixture seeding helper.") from exc

    try:
        return int(seed_toscana_fixture.seed())
    except seed_toscana_fixture.FixtureUnavailable as exc:
        raise RuntimeError(str(exc)) from exc


def query_backend(args: argparse.Namespace, tender_id: int, token: str) -> dict[str, object]:
    payload = {
        "query": args.query,
        "mode": "qa",
        "route_key": "tender",
        "tender_id": tender_id,
        "temperature": 0.0,
        "top_k": args.top_k,
        "retrieval_top_k": args.top_k,
        "retrievers": {"dense": True, "sparse": True, "graph": True},
    }
    with httpx.Client(
        base_url=args.backend_url,
        headers={"Authorization": f"Bearer {token}"},
        timeout=args.timeout,
    ) as client:
        response = client.post("/api/rag/query", json=payload)

    if response.status_code != 200:
        raise RuntimeError(f"RAG query failed: {response.status_code} {response.text[:500]}")
    body = response.json()
    if not isinstance(body, Mapping):
        raise RuntimeError(f"RAG query response must be an object, got {type(body).__name__}.")
    return dict(body)


async def run(args: argparse.Namespace) -> int:
    token = login(args.backend_url, args.admin_user, args.admin_password)
    tender_id = resolve_tender_id(args)
    args.tender_id = tender_id
    retrieval_reports = await run_retrieval_lanes(args)
    response = query_backend(args, tender_id, token)
    payload = build_quality_gate_payload(
        git_sha=git_sha(),
        backend_url=args.backend_url,
        tender_id=tender_id,
        query=args.query,
        retrieval_reports=retrieval_reports,
        response=response,
    )

    report_json = json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True)
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(f"{report_json}\n", encoding="utf-8")

    if args.json:
        print(report_json)
    else:
        print(
            "RAG Graphify quality gate: "
            f"passed={payload['passed']} "
            f"tender_id={tender_id} "
            f"report={out_path}"
        )
    return 0 if payload["passed"] else 1


def main(argv: Sequence[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        parse_source_page_alias_offsets(args.source_page_alias_offsets)
        return asyncio.run(run(args))
    except RuntimeError as exc:
        parser.exit(2, f"{parser.prog}: error: {exc}\n")
    except ValueError as exc:
        parser.error(str(exc))
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
