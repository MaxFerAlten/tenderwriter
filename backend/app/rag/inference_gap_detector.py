"""Gap detection for the tender inference accumulator."""

from __future__ import annotations

from app.rag.inference_accumulator import FacetState, FacetStatus, TenderInferenceAccumulator


class InferenceGapDetector:
    def find_gaps(self, accumulator: TenderInferenceAccumulator) -> list[FacetState]:
        gaps: list[FacetState] = []
        for facet in accumulator.facets.values():
            if not facet.required:
                continue
            if facet.status in {FacetStatus.PENDING, FacetStatus.MISSING}:
                gaps.append(facet)
                continue
            if (
                facet.status == FacetStatus.PARTIAL
                and self._is_critical(facet.key)
                and len(facet.evidence_ids) < self._min_evidence_for(facet.key)
            ):
                gaps.append(facet)
        return gaps

    def _is_critical(self, facet_key: str) -> bool:
        return facet_key in {
            "identification",
            "cig_lots",
            "amounts",
            "duration",
            "deadlines",
            "requirements",
            "sla_penalties",
            "documents",
        }

    def _min_evidence_for(self, facet_key: str) -> int:
        if facet_key in {"requirements", "sla_penalties", "documents"}:
            return 2
        return 1
