# GPU Ingestion Optimization Design

## Goal

Reduce document ingestion latency while preserving extraction quality and using the
available AMD GPU for embedding, selective high-resolution parsing, and local LLM
work. The design keeps ingestion as one Celery task, isolates it on a dedicated
single-concurrency worker, and avoids full-document OCR or table recognition when
native PDF text is available.

## Current Problem

The current ingestion path always invokes Unstructured PDF parsing with
`strategy="hi_res"` and `infer_table_structure=True`. A 467-page PDF with native
text remained in the parse stage for more than 12 minutes, while the same document
completed with `strategy="fast"` in 42.8 seconds and direct PyMuPDF text extraction
in 0.38 seconds.

Additional avoidable costs are:

- semantic chunking runs separately for each page or section input;
- final chunks are encoded again when Qdrant indexing starts;
- requirement extraction can perform up to 12 sequential LLM calls with up to
  2,048 output tokens each;
- each short-lived ingestion task initializes its own RAG engine;
- general Celery tasks and GPU ingestion currently share one worker definition.

## Architecture

### Worker Topology

Two Celery workers will be defined:

- `celery-worker`: general CPU tasks, consuming the default `celery` queue;
- `celery-ingestion-gpu`: document ingestion only, consuming `ingestion_gpu`,
  with `concurrency=1` and access to `/dev/kfd` and `/dev/dri`.

Celery task routing will send `app.tasks.index_document_task` to
`ingestion_gpu`. Existing callers may continue using `.delay()` because routing
is centralized in Celery configuration.

The ingestion worker will use a prefork process with one child. The child will
warm the embedding model once on startup and retain it across tasks. General
workers will not preload embedding or Unstructured inference models.

The local Gemma server remains a separate service. This design prevents multiple
ingestion jobs from competing for the GPU, but it does not serialize all LLM
traffic with ingestion. Cross-service GPU admission control is intentionally out
of scope for this conservative iteration.

### Adaptive PDF Parsing

PDF parsing will begin with a lightweight PyMuPDF preflight performed page by
page. The preflight records:

- native text character count;
- image count and image coverage where available;
- page drawing and table-grid indicators;
- table-like text patterns such as repeated columns and delimiter density.

Pages are classified as:

- `native`: enough usable text is already present;
- `ocr`: text is absent or below the configured minimum;
- `table`: native or scanned page with strong table indicators.

The default native-text threshold is 80 non-whitespace characters. It will be
configurable because short cover pages and separator pages must not force OCR.

The parser then:

1. Runs Unstructured `strategy="fast"` once for the complete PDF.
2. Keeps fast-parser elements for native pages.
3. Groups selected OCR and table pages into temporary PDFs using PyMuPDF.
4. Runs `hi_res` only for those temporary PDFs.
5. Enables `infer_table_structure=True` only for table groups.
6. Remaps temporary page numbers to source PDF page numbers.
7. Replaces fast elements only on pages successfully enriched by `hi_res`.

If selective `hi_res` fails, the pipeline keeps the fast elements for that page
and records an ingestion warning. A parser crash must not silently produce an
empty document.

For fully scanned PDFs every content page may be selected, but processing still
uses bounded page groups rather than one unbounded full-document operation.

### Selective Table Recognition

Table recognition is enabled only when at least one strong indicator is present:

- PyMuPDF table detection reports a table;
- the page has repeated aligned text columns;
- multiple horizontal and vertical drawing lines form a grid;
- extracted text contains a sustained delimiter or multi-column pattern.

Weak signals such as a single pipe character or one horizontal line are
insufficient. Table candidates that also require OCR are processed once with
both OCR and table inference enabled.

The result retains existing table metadata contracts:

- `is_table`;
- `text_as_html`;
- original source page number.

### Batched Chunking And Embedding

The chunker will expose a document-level batch API accepting all
`(text, metadata)` inputs. It will:

1. Split every input into sentences while preserving input ownership.
2. Encode all sentences in bounded GPU batches for semantic boundary detection.
3. Build final chunks and assign document-wide chunk indices.
4. Encode all final chunk texts in bounded GPU batches exactly once.
5. Return chunks carrying their precomputed dense vectors.

Sentence vectors and final chunk vectors are intentionally separate: sentence
vectors find semantic boundaries, while final chunk vectors represent the text
stored in Qdrant. The optimization removes repeated final-chunk encoding, not the
semantically distinct boundary pass.

`DenseRetriever.index_chunks` will accept optional precomputed vectors. When all
chunks provide compatible vectors, it performs only Qdrant point construction
and upsert. It falls back to the current embedder call for callers that do not
provide vectors.

Batch sizes remain configurable. The embedding model must report the requested
device and resolved runtime device in logs so a CPU fallback cannot go unnoticed.

### Requirement Section Selection

LLM requirement extraction will no longer process the first sections in document
order. A deterministic selector will score and deduplicate sections before any
LLM call.

Scoring signals include:

- requirement-oriented section titles;
- mandatory language and procurement action density;
- heuristic requirement candidate count;
- participation, eligibility, exclusion, certification, insurance, SLA,
  security, privacy, technical specification, and submission terminology;
- procedure identity metadata when a document combines multiple procedures.

Selection guarantees procedure diversity before filling remaining slots by
score. Near-duplicate sections are removed using normalized text fingerprints.

New defaults:

- maximum selected sections: 6;
- maximum generated tokens per section: 1,024;
- existing prompt-window limits remain enforced.

Both values remain configurable. The selector emits chosen section names, scores,
and rejection reasons to structured debug logs without logging document content.

### Model Warm-Up

The ingestion worker process startup hook will:

1. Validate that the configured embedding device is available.
2. Instantiate the cached embedder.
3. Load the SentenceTransformer model.
4. Execute a tiny warm-up batch.
5. Log model name, vector dimension, requested device, resolved device, and
   warm-up duration.

Required model assets must be present in the image or a persistent Hugging Face
cache. Ingestion must not depend on downloading embedding, layout, spaCy, or
table-recognition models during a task.

Unstructured layout and table models remain lazy in memory because most PDFs
will use the fast path. Their assets are prefetched during image build, and the
first selective `hi_res` call may load them from local cache.

If the configured GPU is unavailable, the ingestion worker fails readiness
instead of silently switching the embedding model to CPU. An explicit
configuration flag may permit CPU fallback in development.

## Data Flow

1. Upload commits the `Document` row and enqueues `index_document_task`.
2. Celery routes the task to `ingestion_gpu`.
3. The warm ingestion worker downloads the source object from MinIO.
4. PDF preflight classifies pages.
5. Fast parsing runs for the full PDF.
6. Selective OCR and table enrichment replaces only selected pages.
7. Requirement-relevant sections are selected and sent serially to the local
   LLM with reduced limits.
8. All chunk inputs are processed through the document-level batch API.
9. Final chunk vectors are passed directly to Qdrant indexing.
10. Existing Neo4j, compliance, domain-event, and status flows continue
    unchanged.

## Observability

The parse stage records:

- page count;
- native, OCR, and table page counts;
- fast parse duration;
- selective `hi_res` duration;
- selected page groups;
- parser warnings.

The chunk and index stages record:

- chunk input count;
- sentence count;
- final chunk count;
- boundary embedding duration;
- final embedding duration;
- Qdrant upsert duration;
- requested and resolved embedding device.

Requirement extraction records:

- candidate section count;
- selected section count;
- LLM call count;
- configured output-token limit;
- extraction duration.

No document text, prompt body, credentials, or vector values are logged.

## Error Handling

- PyMuPDF preflight failure runs the full PDF through explicit
  `strategy="fast"` parsing without selective enrichment and records a warning;
  it must not invoke automatic or full-document `hi_res` parsing.
- Fast parser failure raises `DocumentParsingError`.
- Selective `hi_res` failure preserves fast output for affected pages.
- Missing precomputed vectors trigger compatible on-demand embedding.
- Vector count or dimension mismatch fails before deleting existing Qdrant
  points.
- GPU readiness failure prevents the ingestion worker from accepting tasks.
- Celery retries retain deterministic Qdrant IDs and existing dedupe behavior.

## Configuration

New settings will cover:

- ingestion queue name;
- native-text character threshold;
- selective `hi_res` page-group size;
- table detection enablement and confidence threshold;
- model warm-up enablement;
- whether GPU failure may fall back to CPU;
- requirement section limit;
- requirement output-token limit.

Production defaults require GPU availability and selective parsing. Development
may opt into CPU fallback.

## Testing

Focused unit tests will verify:

- native-text PDFs choose fast parsing without OCR;
- scanned pages alone are sent to selective `hi_res`;
- table inference is enabled only for selected table pages;
- source page numbers survive temporary-PDF remapping;
- selective parser failure retains fast elements and emits a warning;
- all chunk inputs use one document-level batch call;
- final chunk vectors are passed to Qdrant without re-encoding;
- legacy callers without vectors still embed correctly;
- requirement sections are scored, deduplicated, procedure-balanced, and limited;
- `index_document_task` routes to `ingestion_gpu`;
- the general worker does not consume ingestion tasks;
- worker warm-up loads the embedding model once and rejects unavailable GPU
  configuration.

Integration tests will run the current ingestion regression suites and a
synthetic mixed PDF containing native-text, scanned, and table pages.

## Acceptance Criteria

- A native-text PDF of approximately 500 pages completes the parse stage in
  under 90 seconds on the current host after warm-up.
- Native-text pages do not invoke OCR or table inference unless classified as
  table candidates.
- A mixed PDF invokes `hi_res` only for selected source pages.
- The ingestion worker reports the AMD GPU as the resolved embedding device.
- One ingestion task causes one final-chunk embedding pass.
- Qdrant receives precomputed vectors without re-encoding them.
- Requirement extraction performs no more than 6 LLM calls by default and uses
  at most 1,024 generated tokens per call.
- No model download occurs during an ingestion task.
- Only one ingestion task runs concurrently.
- Existing ingestion correctness, retry, provenance, and idempotency tests pass.

## Rollout

The change will be enabled through configuration and deployed with the ingestion
worker initially at `concurrency=1`. Before accepting uploads, readiness checks
must confirm Redis connectivity, model cache presence, and GPU availability.

The first production validation will use:

- one large native-text tender PDF;
- one scanned PDF;
- one PDF containing structured tables.

Stage timings and page classifications will be compared with expected values
before wider use.

## Non-Goals

- Splitting one ingestion into multiple Celery tasks.
- Running multiple concurrent ingestion jobs on the single GPU.
- Replacing Unstructured or the local LLM.
- Introducing a global GPU scheduler shared with the llama.cpp service.
- Changing requirement, compliance, graph, or domain-event business rules.
