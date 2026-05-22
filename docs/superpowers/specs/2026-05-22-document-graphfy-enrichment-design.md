# Document Graphfy Enrichment — Operational Spec

**Date**: 2026-05-22
**Branch**: `fix/guardrail-empty-fact-sheet`
**Scope**: add a document-level admin page at `/enrich-graphfy` to trigger supplemental Graphfy enrichment after normal ingestion.

## 1. Problem

Normal document ingestion currently parses files, creates chunks, indexes dense/sparse retrieval data, extracts tender requirements, and syncs requirements into Neo4j. It does not create a per-document Graphfy `graph.json`, store that artifact, or import Graphfy-derived relations into Neo4j as an operator-controlled supplemental step.

The existing Graphify integration pieces are offline/manual:

- `backend/app/services/graphify_enrichment.py` can convert a `graph.json` into Neo4j relation payloads.
- `backend/app/utils/import_graphify_to_neo4j.py` can import a local `graphify-out/graph.json`.
- `rag_graphify_enrichment_enabled` exists in settings, but is not currently wired into ingestion or UI.

## 2. Goal

Create an admin workflow where documents appear in `/enrich-graphfy` as normal ingestion progresses. For each document, the user can trigger Graphfy enrichment only when normal ingestion is complete.

The workflow must:

1. Show one row per ingested document, including the associated tender.
2. Show normal ingestion status and Graphfy enrichment status independently.
3. Provide an `Avvia enrich` action per eligible document.
4. Generate a document-specific Graphfy JSON artifact.
5. Store that JSON artifact in MinIO and link it to the document and tender.
6. Automatically import the generated JSON into Neo4j.
7. Show progress percentage and current stage in the page while the job runs.

## 3. Non-Goals

- Do not run Graphfy automatically for every ingestion.
- Do not write per-document Graphfy artifacts into repository-root `graphify-out/`.
- Do not block or fail normal ingestion if Graphfy enrichment fails.
- Do not replace existing dense/sparse chunk indexing.
- Do not remove the manual `import_graphify_to_neo4j.py` utility.
- Do not make Graphfy enrichment available to non-admin users in this first version.

## 4. Terminology

Use `Graphfy` in the user-facing route and labels because that is the product wording requested for this workflow.

Use `graphify` internally when referring to the underlying CLI/tool and existing backend modules.

## 5. User Experience

### 5.1 Route

Add a new admin page:

```text
/enrich-graphfy
```

The page is an operational table, not a landing page.

### 5.2 Table Columns

Each row represents a document that belongs to a tender:

```text
Documento
Tender
Ingestion
Graphfy enrich
Ultimo JSON
Relazioni Neo4j
Azione
```

Suggested row states:

```text
capitolato.pdf       Gara Toscana   completed     not_started       -            -      Avvia enrich
disciplinare.pdf     Gara Toscana   processing    blocked           -            -      disabled
allegato.pdf         Gara Lazio     completed     importing_neo4j   graph.json   81     progress 84%
```

### 5.3 Action Rules

`Avvia enrich` is enabled only when:

- the user is admin;
- the backend setting `rag_graphify_enrichment_enabled` is true;
- the document normal ingestion status is `completed`;
- no Graphfy run for that document is currently `queued`, `running_graphfy`, `uploading_minio`, or `importing_neo4j`.

The button is disabled when ingestion is pending, processing, failed, or empty.

### 5.4 Progress Bar

The page polls the backend for row status. No websocket is required for the first version.

Progress stages:

```text
0   queued
10  preparing_corpus
20  running_graphfy
65  uploading_minio
80  importing_neo4j
100 completed
```

Failed jobs keep the latest progress and display `failed` plus the backend error message.

## 6. Backend Data Model

Add a dedicated run table instead of overloading `Document`:

```text
graphfy_enrichment_runs
```

Fields:

```text
id
tender_id
document_id
status
stage
progress
minio_bucket
minio_object_name
graph_json_sha256
relations_imported
error_message
started_at
completed_at
created_by
metadata_json
created_at
updated_at
```

Statuses:

```text
queued
preparing_corpus
running_graphfy
uploading_minio
importing_neo4j
completed
failed
cancelled
```

`metadata_json` stores diagnostic details such as:

```json
{
  "source_document_ref": "...",
  "graphify_command": "...",
  "corpus_file_count": 1,
  "node_count": 0,
  "edge_count": 0,
  "duration_ms": 0
}
```

## 7. MinIO Storage

Store generated artifacts in the existing document bucket unless a dedicated graph bucket already exists in local conventions.

Object path:

```text
graphfy/tenders/{tender_id}/documents/{document_id}/runs/{run_id}/graph.json
```

Optional future artifacts can live next to it:

```text
graphfy/tenders/{tender_id}/documents/{document_id}/runs/{run_id}/GRAPH_REPORT.md
graphfy/tenders/{tender_id}/documents/{document_id}/runs/{run_id}/graphify.log
```

The run row is the durable link between:

- tender;
- document;
- MinIO artifact;
- Neo4j import result.

## 8. Backend API

Add an admin router:

```text
GET  /api/graphfy-enrichment/documents
POST /api/graphfy-enrichment/documents/{document_id}/runs
GET  /api/graphfy-enrichment/runs/{run_id}
GET  /api/graphfy-enrichment/documents/{document_id}/runs
```

### 8.1 List Documents

`GET /api/graphfy-enrichment/documents`

Returns documents with tender and latest run summary:

```json
{
  "items": [
    {
      "document_id": 123,
      "filename": "capitolato.pdf",
      "tender_id": 42,
      "tender_title": "Gara Toscana",
      "ingestion_status": "completed",
      "ingestion_progress": 100,
      "latest_run": {
        "id": 9,
        "status": "completed",
        "stage": "completed",
        "progress": 100,
        "minio_object_name": "graphfy/tenders/42/documents/123/runs/9/graph.json",
        "relations_imported": 81,
        "error_message": null
      },
      "can_start": true
    }
  ]
}
```

### 8.2 Start Run

`POST /api/graphfy-enrichment/documents/{document_id}/runs`

Behavior:

1. Verify admin authorization.
2. Verify feature flag is enabled.
3. Verify document exists and belongs to a tender.
4. Verify normal ingestion is complete.
5. Verify no active run exists for that document.
6. Create a queued run row.
7. Dispatch background job.
8. Return the run summary.

### 8.3 Poll Run

`GET /api/graphfy-enrichment/runs/{run_id}`

Returns the current status, progress, MinIO object path, import counts, and error details.

## 9. Background Job

Add a Celery task or existing task-runner equivalent:

```text
run_graphfy_enrichment_task(run_id)
```

Job steps:

1. Load run, document, and tender.
2. Mark `preparing_corpus`, progress 10.
3. Retrieve document content.
4. Create an isolated temporary corpus directory.
5. Write one source file for Graphfy, preferably `source.md`.
6. Mark `running_graphfy`, progress 20.
7. Execute Graphfy against the temporary corpus.
8. Validate that `graphify-out/graph.json` exists and is parseable.
9. Compute SHA-256 and basic graph stats.
10. Mark `uploading_minio`, progress 65.
11. Upload `graph.json` to MinIO.
12. Update run with bucket, object path, hash, and stats.
13. Mark `importing_neo4j`, progress 80.
14. Build enrichment payload with `build_graphify_enrichment_payload`.
15. Import relations into Neo4j through `GraphRetriever.upsert_graphify_relation`.
16. Mark `completed`, progress 100.

On any error:

1. Store `failed`.
2. Store concise `error_message`.
3. Preserve any available diagnostic metadata.
4. Do not alter normal document ingestion state.

## 10. Corpus Source

Initial implementation should use the document text/chunks already produced by normal ingestion when available. This avoids parsing the original PDF twice and keeps enrichment aligned with the text actually indexed for RAG.

Fallback:

- if chunks are unavailable, download the original document from MinIO and parse it through the existing ingestion parser;
- if neither source is available, fail the Graphfy run with a clear error.

## 11. Neo4j Import Semantics

Reuse existing code:

- `build_graphify_enrichment_payload`
- `GraphRetriever.upsert_graphify_relation`

Each imported relation must include:

- `tender_id`
- `document_id`
- `source_document_ref`
- `source_file`
- `source_location`
- Graphfy confidence and review state
- active-for-retrieval flag

Imports must be idempotent per relation identity so re-running enrichment for the same document does not duplicate relations.

## 12. Frontend Design

Add:

```text
frontend/src/pages/EnrichGraphfy.tsx
```

Add route loader and route:

```text
/enrich-graphfy
```

Add admin nav item with an icon such as `GitBranchPlus`, `Network`, or `DatabaseZap` from lucide.

The page should be dense and operational:

- tender/document filter;
- status chips;
- progress bar per active row;
- `Avvia enrich` button per eligible row;
- latest JSON object path;
- relations imported;
- error text for failed runs;
- manual refresh button;
- polling every 2-3 seconds when at least one run is active.

No marketing hero, no nested cards.

## 13. Feature Flag

Use `settings.rag_graphify_enrichment_enabled`.

When false:

- API start endpoint returns a clear disabled error;
- frontend shows the page but disables start actions with a configuration message.

Listing documents may still work so operators can inspect ingestion readiness.

## 14. Security

Only admins can access the route and APIs.

The backend must check tender/document permissions even for admins through existing access helpers where applicable.

The Graphfy process must run in a temporary directory created by the backend and must not accept arbitrary shell paths from the frontend.

The frontend sends only `document_id`, not filesystem paths or MinIO object names.

## 15. Testing Strategy

Backend unit tests:

- list endpoint returns documents with latest run summary;
- start endpoint rejects disabled feature flag;
- start endpoint rejects incomplete ingestion;
- start endpoint creates a queued run for completed document;
- task uploads graph JSON to MinIO mock;
- task imports graph JSON into Neo4j mock;
- task records failed state when Graphfy output is missing.

Frontend tests:

- page renders document rows;
- start button disabled for incomplete ingestion;
- start action calls API and starts polling;
- active rows show progress;
- failed rows show error state.

Integration smoke:

```bash
cd backend
.venv/bin/python -m pytest -q \
  tests/test_graphify_enrichment.py \
  tests/test_graphify_neo4j_import.py
```

## 16. Open Decisions Resolved

- Scope is document-level, not tender-level.
- Enrichment is manually triggered per document.
- Normal ingestion is not blocked by Graphfy.
- Generated Graphfy JSON is stored in MinIO.
- Neo4j import starts automatically after successful JSON upload.
- Progress is polling-based for the first version.
