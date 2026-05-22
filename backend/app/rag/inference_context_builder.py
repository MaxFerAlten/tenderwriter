"""Build generator context from an inference accumulator."""

from __future__ import annotations

from app.rag.inference_accumulator import TenderInferenceAccumulator


class InferenceContextBuilder:
    def build_for_prompt(self, accumulator: TenderInferenceAccumulator) -> str:
        """Context fragment safe to inject into the LLM prompt.

        Only includes graph paths whose underlying confidence is at or above the
        configured active threshold. Confidence scores themselves are stripped
        so the model cannot reason about uncertainty levels.
        """
        return self._build_graph_paths_filtered(accumulator)

    def build_for_trace(self, accumulator: TenderInferenceAccumulator) -> str:
        """Full diagnostic context for observability / UI. Not for LLM prompt."""
        parts = [
            self._build_coverage_block(accumulator),
            self._build_sources(accumulator),
            self._build_graph_paths_verbose(accumulator),
            self._build_missing_block(accumulator),
        ]
        return "\n\n".join(part for part in parts if part.strip())

    def build(self, accumulator: TenderInferenceAccumulator) -> str:
        """Back-compat alias retained for tests and external callers.

        Equivalent to ``build_for_trace`` — never use this when assembling the
        LLM prompt. See ``build_for_prompt``.
        """
        return self.build_for_trace(accumulator)

    def _build_coverage_block(self, acc: TenderInferenceAccumulator) -> str:
        lines = ["COVERAGE_START"]
        for facet in acc.facets.values():
            lines.append(
                " | ".join(
                    [
                        f"facet={facet.key}",
                        f"status={facet.status.value}",
                        f"evidence={len(facet.evidence_ids)}",
                        f"facts={len(facet.fact_keys)}",
                        f"relations={len(facet.relation_ids)}",
                    ]
                )
            )
            if facet.missing_reason:
                lines.append(f"missing_reason={facet.missing_reason}")
        lines.append("COVERAGE_END")
        return "\n".join(lines)

    def _build_sources(self, acc: TenderInferenceAccumulator) -> str:
        lines: list[str] = []
        ordered = sorted(acc.evidence.values(), key=lambda item: -item.score)
        for evidence in ordered:
            facet_key = str(evidence.metadata.get("facet_key") or "")
            lines.extend(
                [
                    (
                        f"SOURCE_START id={evidence.evidence_id} "
                        f"facet={facet_key} source={evidence.source.value}"
                    ),
                    (
                        f"document_id={evidence.document_id} "
                        f"page={evidence.page_number} chunk={evidence.chunk_index}"
                    ),
                    f"source_document_ref={evidence.source_document_ref}",
                    evidence.text,
                    "SOURCE_END",
                ]
            )
        return "\n".join(lines)

    def _build_graph_paths_verbose(self, acc: TenderInferenceAccumulator) -> str:
        if not acc.relations:
            return ""
        lines = ["GRAPH_PATHS_START"]
        for relation in acc.relations.values():
            lines.append(
                f"{relation.source_node} --{relation.relation_type}--> "
                f"{relation.target_node} confidence={relation.confidence}"
            )
            if relation.path:
                lines.append("path=" + " > ".join(relation.path))
        lines.append("GRAPH_PATHS_END")
        return "\n".join(lines)

    def _build_graph_paths_filtered(self, acc: TenderInferenceAccumulator) -> str:
        from app.config import settings  # lazy import — avoids module-level validation

        threshold = settings.rag_graphify_min_active_confidence
        kept = [
            relation
            for relation in acc.relations.values()
            if relation.confidence >= threshold
        ]
        if not kept:
            return ""
        lines = ["GRAPH_PATHS_START"]
        for relation in kept:
            lines.append(
                f"{relation.source_node} --{relation.relation_type}--> "
                f"{relation.target_node}"
            )
            if relation.path:
                lines.append("path=" + " > ".join(relation.path))
        lines.append("GRAPH_PATHS_END")
        return "\n".join(lines)

    def _build_missing_block(self, acc: TenderInferenceAccumulator) -> str:
        missing = acc.missing_required_facets()
        if not missing:
            return ""
        filtered: list = []
        for facet in missing:
            if facet.fact_keys:
                continue
            if any(
                bool(acc.evidence[eid].metadata.get("is_numeric_or_identifier"))
                for eid in facet.evidence_ids
                if eid in acc.evidence
            ):
                continue
            filtered.append(facet)
        if not filtered:
            return ""
        lines = ["MISSING_COVERAGE_START"]
        for facet in filtered:
            reason = facet.missing_reason or "no evidence found"
            lines.append(f"facet={facet.key} reason={reason}")
        lines.append("MISSING_COVERAGE_END")
        return "\n".join(lines)
