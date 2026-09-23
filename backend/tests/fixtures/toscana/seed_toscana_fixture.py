"""Seed the Toscana regression fixture into a dedicated tender."""

from __future__ import annotations

import os
import time
from pathlib import Path

import httpx

BACKEND_URL = os.environ.get("TOSCANA_BACKEND_URL", "http://localhost:8000")
ADMIN_USER = os.environ.get("TOSCANA_ADMIN_USER", "admin@admin.com")
ADMIN_PASSWORD = os.environ.get("TOSCANA_ADMIN_PASSWORD")
TENDER_NAME = os.environ.get("TOSCANA_TENDER_NAME", "toscana_regression")
RAW_DIR = Path(__file__).parent / "raw"


class FixtureUnavailable(RuntimeError):  # noqa: N818 - established fixture control flow
    pass


def _login() -> str:
    if not ADMIN_PASSWORD:
        raise FixtureUnavailable("TOSCANA_ADMIN_PASSWORD env var not set")
    response = httpx.post(
        f"{BACKEND_URL}/api/auth/login",
        json={"email": ADMIN_USER, "password": ADMIN_PASSWORD},
        timeout=30,
    )
    if response.status_code != 200:
        raise FixtureUnavailable(
            f"admin login failed: {response.status_code} {response.text[:200]}"
        )
    payload = response.json()
    token = payload.get("access_token")
    if not token:
        raise FixtureUnavailable(f"login response missing access_token: {payload}")
    return str(token)


def _client(token: str) -> httpx.Client:
    return httpx.Client(
        base_url=BACKEND_URL,
        headers={"Authorization": f"Bearer {token}"},
        timeout=180,
    )


def _ensure_tender(client: httpx.Client) -> int:
    # GET /api/tenders returns {"items": [...], "total": N}
    listing = client.get("/api/tenders")
    listing.raise_for_status()
    payload = listing.json()
    items = payload.get("items", []) if isinstance(payload, dict) else payload
    for entry in items:
        # Tender model uses "title" (not "name")
        if str(entry.get("title") or "").lower() == TENDER_NAME.lower():
            return int(entry["id"])
    # POST /api/tenders with {"title": ...} → 201 {"id": ..., "title": ..., ...}
    creation = client.post("/api/tenders", json={"title": TENDER_NAME})
    creation.raise_for_status()
    return int(creation.json()["id"])


def _ingest_file(client: httpx.Client, tender_id: int, file_path: Path) -> int:
    # POST /api/tenders/{tender_id}/import (multipart, field name "file") → 202
    # Response: {"document_id": ..., "task_id": ..., "filename": ..., ...}
    with file_path.open("rb") as handle:
        response = client.post(
            f"/api/tenders/{tender_id}/import",
            files={"file": (file_path.name, handle)},
        )
    response.raise_for_status()
    payload = response.json()
    return int(payload["document_id"])


def _wait_for_ingestion(client: httpx.Client, document_id: int, timeout_s: int = 600) -> None:
    # GET /api/ingestions returns a list of IngestionMonitorRecord.
    # Each record has "id" (== document_id) and "status" ("pending", "processing",
    # "completed", "failed").  Poll until the target document reaches a terminal state.
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        response = client.get("/api/ingestions", params={"limit": 200})
        response.raise_for_status()
        records = response.json()
        match = next((r for r in records if r.get("id") == document_id), None)
        if match is None:
            # Not yet visible in the monitor — ingestion may not have started
            time.sleep(2)
            continue
        status = str(match.get("status") or "").lower()
        if status == "completed":
            return
        if status == "failed":
            raise FixtureUnavailable(
                f"ingestion failed for document {document_id}: {match.get('error_message')}"
            )
        # pending / processing — keep waiting
        time.sleep(5)
    raise FixtureUnavailable(f"ingestion timeout ({timeout_s}s) for document {document_id}")


def seed() -> int:
    """Seed the Toscana regression fixture and return the tender id."""
    if not RAW_DIR.exists() or not any(RAW_DIR.iterdir()):
        raise FixtureUnavailable(f"no source documents in {RAW_DIR}")
    token = _login()
    with _client(token) as client:
        tender_id = _ensure_tender(client)
        for path in sorted(RAW_DIR.iterdir()):
            if path.suffix.lower() not in {".pdf", ".md", ".txt"}:
                continue
            document_id = _ingest_file(client, tender_id, path)
            _wait_for_ingestion(client, document_id)
    return tender_id


if __name__ == "__main__":
    print(seed())
