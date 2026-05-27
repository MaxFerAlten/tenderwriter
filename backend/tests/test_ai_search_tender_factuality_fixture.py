from __future__ import annotations

import json
from pathlib import Path

from app.rag.procedure_guardrails import FactStatus, build_fact_sheet


FIXTURE_PATH = Path(__file__).parent / "fixtures" / "sardegna_tender_factuality.json"
APP_ROOT = Path(__file__).parents[1] / "app"


def _fixture() -> dict:
    return json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))


def test_sardegna_fixture_uses_general_scoped_fact_sheet_behavior() -> None:
    payload = _fixture()

    sheet = build_fact_sheet(payload["chunks"], query=payload["query"])

    assert sheet.status == FactStatus.VERIFIED
    assert sheet.cigs == tuple(payload["expected"]["cigs"])
    assert sheet.scoped_cigs == tuple(payload["expected"]["scoped_cigs"])
    assert "cig" not in sheet.conflicts
    for duration in payload["expected"]["durations"]:
        assert duration in sheet.durations
    for scoped_duration in payload["expected"]["scoped_durations"]:
        assert scoped_duration in sheet.scoped_durations
    for amount in payload["expected"]["amounts"]:
        assert amount in sheet.amounts


def test_sardegna_fixture_values_are_not_hardcoded_in_production_python() -> None:
    payload = _fixture()
    production_text = "\n".join(
        path.read_text(encoding="utf-8", errors="ignore")
        for path in APP_ROOT.rglob("*.py")
    )

    for forbidden in payload["forbidden_in_production_python"]:
        assert forbidden not in production_text
