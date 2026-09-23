"""Generated-answer quality checks for RAG/Graphify regression gates."""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass

SLOT_PATTERNS: dict[str, tuple[re.Pattern[str], re.Pattern[str]]] = {
    "cig": (
        re.compile(r"\bCIG\b[^.]{0,80}non\s+verificat[oa]\b", re.IGNORECASE),
        re.compile(r"\bCIG\s+(?=[A-Z0-9]*\d)[A-Z0-9]{8,}", re.IGNORECASE),
    ),
    "importo": (
        re.compile(r"\bimport[oi]\b[^.]{0,80}non\s+verificat[oa]\b", re.IGNORECASE),
        re.compile(r"(?:\u20ac|EUR|euro)\s*[\d.]+,\d{2}", re.IGNORECASE),
    ),
    "id_procedura": (
        re.compile(r"\bID\s+procedura\b[^.]{0,80}non\s+verificat[oa]\b", re.IGNORECASE),
        re.compile(r"\bID\s+procedura\s+[\w\-/]+", re.IGNORECASE),
    ),
    "sede": (
        re.compile(r"\bsede\b[^.]{0,80}non\s+verificat[ao]\b", re.IGNORECASE),
        re.compile(r"\b(Firenze|Piazza\s+Duomo)\b", re.IGNORECASE),
    ),
}

SENSITIVE_CLAIMS = (
    "ACN",
    "IaaS",
    "PaaS",
    "Self Managed",
    "Fully Managed",
    "5%",
    "90%",
    "95%",
    "100%",
)

_DURATION_QUALIFIERS = ("rinnovo", "proroga", "fase", "transitoria", "regime")


@dataclass(frozen=True)
class GenerationQualityReport:
    passed: bool
    placeholder_value_collisions: tuple[str, ...]
    unsupported_sensitive_claims: tuple[str, ...]
    unverified_marker_count: int
    duration_coherence: dict[str, object]
    failures: tuple[str, ...]

    def as_dict(self) -> dict[str, object]:
        return asdict(self)


def retrieved_corpus_from_sources(sources: Sequence[Mapping[str, object]]) -> str:
    texts = [
        str(source.get("text") or "").strip()
        for source in sources
        if str(source.get("text") or "").strip()
    ]
    return "\n".join(texts).casefold()


def _placeholder_value_collisions(answer: str) -> tuple[str, ...]:
    return tuple(
        slot
        for slot, (placeholder_pattern, value_pattern) in SLOT_PATTERNS.items()
        if placeholder_pattern.search(answer) and value_pattern.search(answer)
    )


def _claim_pattern(claim: str) -> re.Pattern[str]:
    if claim.endswith("%"):
        return re.compile(rf"(?<!\d){re.escape(claim)}(?!\d)", re.IGNORECASE)
    return re.compile(re.escape(claim), re.IGNORECASE)


def _unsupported_sensitive_claims(answer: str, evidence_corpus: str) -> tuple[str, ...]:
    unsupported: list[str] = []
    for claim in SENSITIVE_CLAIMS:
        pattern = _claim_pattern(claim)
        if pattern.search(answer) and not pattern.search(evidence_corpus):
            unsupported.append(claim)
    return tuple(unsupported)


def _window_around(value: str, needle: str, radius: int = 120) -> str:
    index = value.find(needle)
    if index < 0:
        return ""
    return value[max(0, index - radius) : index + len(needle) + radius]


def _duration_coherence(answer: str) -> dict[str, object]:
    normalized = answer.casefold()
    has_60 = "60 mesi" in normalized
    has_12 = "12 mesi" in normalized
    if not (has_60 and has_12):
        return {
            "passed": True,
            "has_12_months": has_12,
            "has_60_months": has_60,
            "reason": None,
        }

    windows = (
        _window_around(normalized, "12 mesi"),
        _window_around(normalized, "60 mesi"),
    )
    qualified = all(
        any(qualifier in window for qualifier in _DURATION_QUALIFIERS)
        for window in windows
    )
    return {
        "passed": qualified,
        "has_12_months": has_12,
        "has_60_months": has_60,
        "reason": None
        if qualified
        else "12 mesi and 60 mesi appear without distinct nearby context",
    }


def evaluate_generation_quality(
    answer: str,
    evidence_corpus: str,
    *,
    max_unverified_markers: int = 3,
) -> GenerationQualityReport:
    normalized_answer = str(answer or "")
    normalized_evidence = str(evidence_corpus or "")
    collisions = _placeholder_value_collisions(normalized_answer)
    unsupported_claims = _unsupported_sensitive_claims(
        normalized_answer,
        normalized_evidence,
    )
    unverified_marker_count = normalized_answer.casefold().count("non verificat")
    duration_coherence = _duration_coherence(normalized_answer)

    failures: list[str] = []
    if collisions:
        failures.append(
            "placeholder/value collisions: " + ", ".join(collisions)
        )
    if unsupported_claims:
        failures.append(
            "unsupported sensitive claims: " + ", ".join(unsupported_claims)
        )
    if unverified_marker_count > max_unverified_markers:
        failures.append(
            f"too many non verificato markers: {unverified_marker_count}"
        )
    if not bool(duration_coherence["passed"]):
        failures.append(str(duration_coherence["reason"]))

    return GenerationQualityReport(
        passed=not failures,
        placeholder_value_collisions=collisions,
        unsupported_sensitive_claims=unsupported_claims,
        unverified_marker_count=unverified_marker_count,
        duration_coherence=duration_coherence,
        failures=tuple(failures),
    )


def assert_generation_quality(answer: str, evidence_corpus: str) -> None:
    report = evaluate_generation_quality(answer, evidence_corpus)
    if not report.passed:
        raise AssertionError("; ".join(report.failures))
