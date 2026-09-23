"""Extract stable facts from accumulated RAG evidence."""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass

from app.rag.inference_accumulator import AccumulatedEvidence, AccumulatedFact

_CIG_RE = re.compile(  # digit required: skip "CIG derivato" (bug/002.md)
    r"\bCIG\s*((?=[A-Z0-9]*\d)[A-Z0-9]{8,})\b", re.IGNORECASE
)
_AMOUNT_RE = re.compile(r"(?:€|\beuro\b)\s*([\d.]+,\d{2})", re.IGNORECASE)
_DURATION_RE = re.compile(r"\b(\d{1,3})\s*(giorni|mesi|anni)\b", re.IGNORECASE)


@dataclass(frozen=True, slots=True)
class FactCandidate:
    fact_key: str
    facet_key: str
    value: str
    normalized_value: str | None
    evidence_id: str
    confidence: float
    is_numeric_or_identifier: bool

    def to_accumulated_fact(self) -> AccumulatedFact:
        return AccumulatedFact(
            fact_key=self.fact_key,
            facet_key=self.facet_key,
            value=self.value,
            normalized_value=self.normalized_value,
            confidence=self.confidence,
            evidence_ids=[self.evidence_id],
            is_numeric_or_identifier=self.is_numeric_or_identifier,
        )


class InferenceFactRegistry:
    def extract_candidates(self, evidence: AccumulatedEvidence) -> list[FactCandidate]:
        candidates: list[FactCandidate] = []
        text = evidence.text or ""

        for match in _CIG_RE.finditer(text):
            value = f"CIG {match.group(1).upper()}"
            candidates.append(
                FactCandidate(
                    fact_key=self._fact_key("cig", value),
                    facet_key="cig_lots",
                    value=value,
                    normalized_value=match.group(1).upper(),
                    evidence_id=evidence.evidence_id,
                    confidence=evidence.score,
                    is_numeric_or_identifier=True,
                )
            )

        for match in _AMOUNT_RE.finditer(text):
            value = match.group(0)
            normalized = self._normalize_amount(match.group(1))
            candidates.append(
                FactCandidate(
                    fact_key=self._fact_key("amount", normalized),
                    facet_key="amounts",
                    value=value,
                    normalized_value=normalized,
                    evidence_id=evidence.evidence_id,
                    confidence=evidence.score,
                    is_numeric_or_identifier=True,
                )
            )

        for match in _DURATION_RE.finditer(text):
            value = match.group(0)
            normalized = f"{match.group(1)} {match.group(2).casefold()}"
            candidates.append(
                FactCandidate(
                    fact_key=self._fact_key("duration", normalized),
                    facet_key="duration",
                    value=value,
                    normalized_value=normalized,
                    evidence_id=evidence.evidence_id,
                    confidence=evidence.score,
                    is_numeric_or_identifier=True,
                )
            )
        return candidates

    def _fact_key(self, kind: str, value: str) -> str:
        digest = hashlib.sha1(value.casefold().encode("utf-8")).hexdigest()[:12]
        return f"{kind}:{digest}"

    def _normalize_amount(self, value: str) -> str:
        return value.replace(".", "").replace(",", ".")

