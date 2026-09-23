"""Deterministic fact extraction for tender inference accumulation."""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

from app.rag.inference_accumulator import (
    AccumulatedEvidence,
    AccumulatedFact,
    TenderInferenceAccumulator,
)

_CIG_RE = re.compile(  # digit required: skip "CIG derivato" (bug/002.md)
    r"\bCIG\s*[:\-]?\s*((?=[A-Z0-9]*\d)[A-Z0-9]{8,12})\b", re.IGNORECASE
)
_PROCEDURE_ID_RE = re.compile(r"\b[0-9]{5,6}/(?:20)?[0-9]{2}\b", re.IGNORECASE)
_MONEY_NUMBER_PATTERN = r"(?:\d{1,3}(?:\.\d{3})+|\d+)(?:[,.]\d{2})?"
_MONEY_RE = re.compile(
    rf"(?:€\s*(?P<prefix>{_MONEY_NUMBER_PATTERN})|"
    rf"(?P<suffix>{_MONEY_NUMBER_PATTERN})\s*(?:€|euro))",
    re.IGNORECASE,
)
_DURATION_RE = re.compile(r"\b(\d{1,4})\s*(giorni?|mesi|anni?)\b", re.IGNORECASE)
_DATE_RE = re.compile(r"\b(\d{1,2})[/-](\d{1,2})[/-]((?:20)?\d{2})\b")
_PERCENTAGE_RE = re.compile(
    r"\b([1-9][0-9]?(?:[,.][0-9]+)?|100(?:[,.]0+)?)\s*%",
    re.IGNORECASE,
)

FACT_TYPES_BY_FACET: dict[str, tuple[str, ...]] = {
    "identification": ("procedure_id", "cig"),
    "cig_lots": ("cig", "procedure_id"),
    "amounts": ("amount", "percentage"),
    "duration": ("duration",),
    "deadlines": ("date", "duration"),
    "platform": ("procedure_id",),
    "scoring": ("percentage", "amount"),
    "certifications": (),
    "sla_penalties": ("percentage", "duration", "amount"),
    "documents": ("procedure_id", "date"),
}

ALL_FACT_TYPES: tuple[str, ...] = (
    "cig",
    "procedure_id",
    "amount",
    "duration",
    "date",
    "percentage",
)


@dataclass(frozen=True, slots=True)
class ExtractedTenderFact:
    fact_type: str
    value: str
    normalized_value: str


class TenderFactRegistry:
    def extract_from_evidence(
        self,
        facet_key: str,
        evidence: AccumulatedEvidence,
    ) -> list[AccumulatedFact]:
        return extract_facts_from_evidence(facet_key, evidence)

    def add_evidence_facts(
        self,
        accumulator: TenderInferenceAccumulator,
        facet_key: str,
        evidence: AccumulatedEvidence,
    ) -> list[AccumulatedFact]:
        facts = self.extract_from_evidence(facet_key, evidence)
        for fact in facts:
            accumulator.add_fact(fact)
        return facts


def extract_facts_from_evidence(
    facet_key: str,
    evidence: AccumulatedEvidence,
) -> list[AccumulatedFact]:
    facts = _extract_tender_facts(str(evidence.text or ""), _fact_types_for_facet(facet_key))
    return [
        AccumulatedFact(
            fact_key=f"{facet_key}:{fact.fact_type}",
            facet_key=facet_key,
            value=fact.value,
            normalized_value=fact.normalized_value,
            confidence=evidence.score,
            evidence_ids=[evidence.evidence_id],
            is_numeric_or_identifier=True,
            conflict_group=f"{facet_key}:{fact.fact_type}",
            metadata={
                "fact_type": fact.fact_type,
                "source": evidence.source.value,
                "tender_id": evidence.tender_id,
                "document_id": evidence.document_id,
                "chunk_index": evidence.chunk_index,
                "page_number": evidence.page_number,
                "source_document_ref": evidence.source_document_ref,
            },
        )
        for fact in facts
    ]


def _fact_types_for_facet(facet_key: str) -> tuple[str, ...]:
    return FACT_TYPES_BY_FACET.get(facet_key, ALL_FACT_TYPES)


def _extract_tender_facts(text: str, fact_types: Iterable[str]) -> list[ExtractedTenderFact]:
    requested = tuple(fact_types)
    facts: list[ExtractedTenderFact] = []

    for fact_type in requested:
        if fact_type == "cig":
            facts.extend(_extract_cigs(text))
        elif fact_type == "procedure_id":
            facts.extend(_extract_procedure_ids(text))
        elif fact_type == "amount":
            facts.extend(_extract_amounts(text))
        elif fact_type == "duration":
            facts.extend(_extract_durations(text))
        elif fact_type == "date":
            facts.extend(_extract_dates(text))
        elif fact_type == "percentage":
            facts.extend(_extract_percentages(text))

    return _dedupe_facts(facts)


def _extract_cigs(text: str) -> list[ExtractedTenderFact]:
    return [
        ExtractedTenderFact("cig", match.group(0), match.group(1).upper())
        for match in _CIG_RE.finditer(text)
    ]


def _extract_procedure_ids(text: str) -> list[ExtractedTenderFact]:
    return [
        ExtractedTenderFact("procedure_id", match.group(0), match.group(0))
        for match in _PROCEDURE_ID_RE.finditer(text)
    ]


def _extract_amounts(text: str) -> list[ExtractedTenderFact]:
    facts: list[ExtractedTenderFact] = []
    for match in _MONEY_RE.finditer(text):
        number = match.group("prefix") or match.group("suffix") or ""
        normalized = _normalize_money(number)
        if normalized:
            facts.append(ExtractedTenderFact("amount", match.group(0), normalized))
    return facts


def _extract_durations(text: str) -> list[ExtractedTenderFact]:
    facts: list[ExtractedTenderFact] = []
    for match in _DURATION_RE.finditer(text):
        number = str(int(match.group(1)))
        unit = _normalize_duration_unit(match.group(2))
        normalized = f"{number} {unit}"
        facts.append(ExtractedTenderFact("duration", match.group(0), normalized))
    return facts


def _extract_dates(text: str) -> list[ExtractedTenderFact]:
    facts: list[ExtractedTenderFact] = []
    for match in _DATE_RE.finditer(text):
        day = int(match.group(1))
        month = int(match.group(2))
        year = int(match.group(3))
        if year < 100:
            year += 2000
        if not (1 <= day <= 31 and 1 <= month <= 12):
            continue
        normalized = f"{year:04d}-{month:02d}-{day:02d}"
        facts.append(ExtractedTenderFact("date", match.group(0), normalized))
    return facts


def _extract_percentages(text: str) -> list[ExtractedTenderFact]:
    return [
        ExtractedTenderFact(
            "percentage",
            match.group(0),
            f"{_normalize_decimal_text(match.group(1))}%",
        )
        for match in _PERCENTAGE_RE.finditer(text)
    ]


def _normalize_duration_unit(value: str) -> str:
    unit = " ".join(str(value or "").casefold().split())
    if unit.startswith("giorn"):
        return "giorni"
    if unit.startswith("mes"):
        return "mesi"
    return "anni"


def _normalize_money(value: str) -> str:
    normalized = _normalize_decimal_text(value)
    try:
        return format(Decimal(normalized).quantize(Decimal("0.01")), "f")
    except InvalidOperation:
        return normalized


def _normalize_decimal_text(value: str) -> str:
    raw = str(value or "").strip()
    if "," in raw:
        return raw.replace(".", "").replace(",", ".")
    if raw.count(".") > 1:
        return raw.replace(".", "")
    return raw


def _dedupe_facts(facts: Iterable[ExtractedTenderFact]) -> list[ExtractedTenderFact]:
    seen: set[tuple[str, str]] = set()
    deduped: list[ExtractedTenderFact] = []
    for fact in facts:
        key = (fact.fact_type, fact.normalized_value.casefold())
        if key in seen:
            continue
        seen.add(key)
        deduped.append(fact)
    return deduped
