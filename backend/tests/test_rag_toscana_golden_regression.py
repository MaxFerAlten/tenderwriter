"""Golden-output regression test on the Regione Toscana tender.

Marked `live_llm`. Skipped if the llama-tender container, the backend, or the
Toscana fixture are unavailable. Runs against a real LLM generator end-to-end.
"""

from __future__ import annotations

import os
import re

import httpx
import pytest

from tests.fixtures.toscana import seed_toscana_fixture

pytestmark = pytest.mark.live_llm

BACKEND_URL = os.environ.get("TOSCANA_BACKEND_URL", "http://localhost:8000")
ADMIN_USER = os.environ.get("TOSCANA_ADMIN_USER", "admin@admin.com")
ADMIN_PASSWORD = os.environ.get("TOSCANA_ADMIN_PASSWORD")
QUERY = "riassumi la gara della regione toscana in tutti i dettagli con 1500 parole"

SLOT_PATTERNS: dict[str, tuple[re.Pattern[str], re.Pattern[str]]] = {
    "cig": (
        re.compile(r"\bCIG\b[^.]{0,80}non\s+verificat[oa]\b", re.IGNORECASE),
        re.compile(r"\bCIG\s+[A-Z0-9]{8,}", re.IGNORECASE),
    ),
    "importo": (
        re.compile(r"\bimport[oi]\b[^.]{0,80}non\s+verificat[oa]\b", re.IGNORECASE),
        re.compile(r"€\s*[\d.]+,\d{2}"),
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


def _login() -> str:
    if not ADMIN_PASSWORD:
        pytest.skip("TOSCANA_ADMIN_PASSWORD not set")
    try:
        response = httpx.post(
            f"{BACKEND_URL}/api/auth/login",
            json={"email": ADMIN_USER, "password": ADMIN_PASSWORD},
            timeout=15,
        )
    except Exception as exc:
        pytest.skip(f"backend unreachable: {exc}")
    if response.status_code != 200:
        pytest.skip(f"admin login failed: {response.status_code}")
    return str(response.json()["access_token"])


def _skip_unless_live() -> tuple[int, str]:
    token = _login()
    try:
        tender_id = seed_toscana_fixture.seed()
    except seed_toscana_fixture.FixtureUnavailable as exc:
        pytest.skip(f"fixture unavailable: {exc}")
    return tender_id, token


def _query(tender_id: int, token: str) -> dict:
    with httpx.Client(
        base_url=BACKEND_URL,
        headers={"Authorization": f"Bearer {token}"},
        timeout=180,
    ) as client:
        response = client.post(
            "/api/rag/query",
            json={
                "tender_id": tender_id,
                "text": QUERY,
                "generation": {"temperature": 0.0, "max_tokens": 2500},
            },
        )
        response.raise_for_status()
        return response.json()


def _retrieved_corpus(response: dict) -> str:
    sources = response.get("sources") or []
    return "\n".join(str(source.get("text") or "") for source in sources).casefold()


def _assert_no_placeholder_value_pair(output: str) -> None:
    for slot, (placeholder, value) in SLOT_PATTERNS.items():
        if placeholder.search(output) and value.search(output):
            pytest.fail(
                f"slot={slot}: output contains both placeholder and real value"
            )


def _assert_duration_coherence(output: str) -> None:
    if "60 mesi" in output and "12 mesi" in output:
        qualifiers = ("rinnovo", "proroga", "fase", "transitoria", "regime")
        twelve_window = output.lower().split("12 mesi", 1)
        sixty_window = output.lower().split("60 mesi", 1)

        def _has_qualifier(parts: list[str]) -> bool:
            if len(parts) < 2:
                return False
            window = (parts[0][-120:] + parts[1][:120]).lower()
            return any(qualifier in window for qualifier in qualifiers)

        if not (_has_qualifier(twelve_window) and _has_qualifier(sixty_window)):
            pytest.fail("output presents 60 vs 12 months without distinguishing context")


def _assert_no_invented_sensitive_claims(output: str, evidence_corpus: str) -> None:
    output_lower = output.lower()
    missing: list[str] = []
    for claim in SENSITIVE_CLAIMS:
        if claim.lower() in output_lower and claim.lower() not in evidence_corpus:
            missing.append(claim)
    if missing:
        pytest.fail(
            "claims present in output but absent from retrieved evidence: "
            + ", ".join(missing)
        )


def _assert_no_unverified_blanket(output: str) -> None:
    if output.lower().count("non verificat") > 3:
        pytest.fail("output contains more than three 'non verificato' markers")


def test_toscana_summary_does_not_regress() -> None:
    tender_id, token = _skip_unless_live()
    response = _query(tender_id, token)
    output = str(response.get("answer") or response.get("text") or "")
    evidence_corpus = _retrieved_corpus(response)
    assert output, "empty answer from backend"

    _assert_no_placeholder_value_pair(output)
    _assert_duration_coherence(output)
    _assert_no_invented_sensitive_claims(output, evidence_corpus)
    _assert_no_unverified_blanket(output)
