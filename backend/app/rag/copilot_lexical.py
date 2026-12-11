from __future__ import annotations

import json
import re
from collections.abc import Iterable
from typing import Any

from app.rag.search_metadata import safe_search_metadata


def parse_keyword_expansion(value: str, *, maximum: int = 15) -> list[str]:
    """Parse a Copilot keyword list, returning only short, non-empty search terms."""
    text = (value or "").strip()
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.IGNORECASE)
    candidates: list[Any] = []
    try:
        payload = json.loads(text)
    except (TypeError, ValueError):
        payload = None

    if isinstance(payload, dict):
        raw = payload.get("keywords") or payload.get("parole_chiave") or payload.get("terms")
        if isinstance(raw, str):
            candidates = re.split(r"[,;\n]", raw)
        elif isinstance(raw, list):
            candidates = raw
    elif isinstance(payload, list):
        candidates = payload

    if not candidates:
        candidates = re.split(r"[,;\n]", text)

    terms: list[str] = []
    seen: set[str] = set()
    for candidate in candidates:
        if not isinstance(candidate, str):
            continue
        term = re.sub(r"^\s*(?:[-*•]|\d+[.)])\s*", "", candidate)
        term = re.sub(r"^(?:parole chiave|keyword|sinonimi)\s*:\s*", "", term, flags=re.I)
        term = re.sub(r"\s+", " ", term).strip(" \t\r\n\"'`.,;:")
        if not term or len(term) > 80:
            continue
        normalized = term.casefold()
        if normalized not in seen:
            seen.add(normalized)
            terms.append(term)
        if len(terms) >= maximum:
            break
    return terms if len(terms) >= 8 else []


def merge_ranked_lexical_results(
    result_lists: Iterable[Iterable[Any]],
    *,
    query_weights: Iterable[float] | None = None,
) -> list[dict[str, Any]]:
    """Merge normalized BM25 rankings by best weighted score plus small rank agreement."""
    lists = [list(results) for results in result_lists]
    weights = list(query_weights or ())
    if len(weights) < len(lists):
        weights.extend([0.8] * (len(lists) - len(weights)))

    merged: dict[tuple[str, str], dict[str, Any]] = {}
    for query_index, results in enumerate(lists):
        weight = weights[query_index]
        for rank, result in enumerate(results, start=1):
            metadata = result.metadata if isinstance(result.metadata, dict) else {}
            document_key = str(metadata.get("document_key") or "")
            chunk_index = str(metadata.get("chunk_index", result.chunk_index))
            key = (document_key, chunk_index)
            score = max(0.0, min(1.0, float(result.score))) * weight
            current = merged.get(key)
            if current is None:
                current = {
                    "text": result.text,
                    "score": score,
                    "metadata": safe_search_metadata(metadata, result.text),
                    "_query_matches": 1,
                    "_rank_score": 1.0 / rank,
                }
                merged[key] = current
            else:
                current["_query_matches"] += 1
                current["_rank_score"] += 1.0 / rank
                current["score"] = max(current["score"], score)

    output = []
    for item in merged.values():
        matches = item.pop("_query_matches")
        rank_score = item.pop("_rank_score")
        agreement_bonus = (
            min(0.12, (matches - 1) * 0.04 + min(rank_score, 1.0) * 0.02)
            if matches > 1
            else 0.0
        )
        item["score"] = min(1.0, item["score"] + agreement_bonus)
        item["metadata"]["source"] = "sparse"
        item["metadata"]["retrieval_mode"] = "lexical_only"
        output.append(item)
    output.sort(key=lambda result: result["score"], reverse=True)
    return output
