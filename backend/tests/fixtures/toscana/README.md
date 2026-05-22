# Toscana Regression Fixture

This fixture re-ingests the Regione Toscana tender documents that produced the
2026-05-22 generation regression (placeholder/value co-occurrence, invented ACN
and IaaS specifics, contradictory durations).

Documents are NOT checked into git (size + anonymisation review pending). Either:

1. Run `seed_toscana_fixture.py` against a live stack — it copies the documents
   from the production MinIO bucket into a dedicated test tender.

2. Or place anonymised copies in `backend/tests/fixtures/toscana/raw/` and the
   seed script will use those instead.

The seed script:
- logs in as admin via /api/auth/login,
- creates (or reuses) a tender named `toscana_regression` via /api/tenders,
- ingests every `*.pdf` / `*.md` / `*.txt` found in `raw/` via /api/tenders/{id}/import,
- waits for ingestion to complete (via /api/ingestions polling),
- returns the tender id, which the live-LLM test consumes via the
  `TOSCANA_FIXTURE_TENDER_ID` env var (or invokes the script in-process).

Environment variables consumed:
- `TOSCANA_BACKEND_URL` (default: `http://localhost:8000`)
- `TOSCANA_ADMIN_USER` (default: `admin@admin.com`)
- `TOSCANA_ADMIN_PASSWORD` (required)
- `TOSCANA_TENDER_NAME` (default: `toscana_regression`)

## Quality Gate Report

Run the operational before/after report from `backend/`:

```bash
TOSCANA_ADMIN_PASSWORD=... \
.venv/bin/python -m app.utils.rag_graphify_quality_gate \
  --out reports/rag-graphify-quality-gate-toscana.json
```

Generated reports are local/CI artifacts and are not committed by default.
