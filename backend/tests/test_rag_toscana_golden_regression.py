"""Golden-output regression test on the Regione Toscana tender.

Marked `live_llm`. Skipped if the llama-tender container, the backend, or the
Toscana fixture are unavailable. Runs against a real LLM generator end-to-end.
"""

from __future__ import annotations

import os

import httpx
import pytest

from app.services.rag_generation_quality import (
    assert_generation_quality,
    retrieved_corpus_from_sources,
)
from tests.fixtures.toscana import seed_toscana_fixture

pytestmark = pytest.mark.live_llm

BACKEND_URL = os.environ.get("TOSCANA_BACKEND_URL", "http://localhost:8000")
ADMIN_USER = os.environ.get("TOSCANA_ADMIN_USER", "admin@admin.com")
ADMIN_PASSWORD = os.environ.get("TOSCANA_ADMIN_PASSWORD")
QUERY = "riassumi la gara della regione toscana in tutti i dettagli con 1500 parole"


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
                "query": QUERY,
                "mode": "qa",
                "route_key": "tender",
                "temperature": 0.0,
                "retrievers": {"dense": True, "sparse": True, "graph": True},
            },
        )
        response.raise_for_status()
        return response.json()


def test_toscana_summary_does_not_regress() -> None:
    tender_id, token = _skip_unless_live()
    response = _query(tender_id, token)
    output = str(response.get("answer") or response.get("text") or "")
    evidence_corpus = retrieved_corpus_from_sources(response.get("sources") or [])
    assert output, "empty answer from backend"

    assert_generation_quality(output, evidence_corpus)
