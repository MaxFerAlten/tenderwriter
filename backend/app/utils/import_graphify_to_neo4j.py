#!/usr/bin/env python3
"""Import Graphify graph.json enrichment into Neo4j."""

from __future__ import annotations

import argparse
import asyncio
from pathlib import Path

from app.rag.graph_retriever import GraphRetriever
from app.services.graphify_enrichment import build_graphify_enrichment_payload


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Import Graphify enrichment into Neo4j.")
    parser.add_argument("--graph", type=Path, default=Path("graphify-out/graph.json"))
    parser.add_argument("--tender-id", type=int)
    parser.add_argument("--document-id", type=int)
    parser.add_argument("--source-document-ref")
    return parser


async def _main() -> int:
    args = build_parser().parse_args()
    payload = build_graphify_enrichment_payload(
        args.graph,
        tender_id=args.tender_id,
        document_id=args.document_id,
        source_document_ref=args.source_document_ref,
    )
    graph = GraphRetriever()
    await graph.initialize()
    try:
        imported = await payload.import_into(graph)
    finally:
        await graph.shutdown()
    print({"imported_relations": imported})
    return 0


def main() -> int:
    return asyncio.run(_main())


if __name__ == "__main__":
    raise SystemExit(main())
