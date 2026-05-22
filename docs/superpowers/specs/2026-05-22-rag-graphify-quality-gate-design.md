# RAG Graphify Quality Gate — Operational Spec

**Date**: 2026-05-22
**Branch**: `work/graphify-regression-fix`
**Scope**: turn the Graphify regression lesson into a repeatable before/after quality gate for retrieval and generated answers.

## 1. Problem

The Graphify integration improved retrieval metrics but degraded the generated answer on the Regione Toscana tender. The failing user-visible output mixed verified values with placeholders such as `ID procedura non verificato` and `importo non verificato`, introduced unsupported sensitive claims such as ACN and IaaS/PaaS details, and described durations inconsistently.

Existing metrics were insufficient because they measured retrieval-side behavior with stubbed retrievers and did not validate the final LLM output. A green retrieval test hid a generation regression.

## 2. Evidence

Current retrieval reports show the mismatch clearly:

- dense+sparse baseline: recall `0.56`, precision `0.2337`, source page hit `0.56`
- graph-safe: recall `0.68`, precision `0.2459`, source page hit `0.80`
- graph-only: recall `0.08`, precision `0.0187`, source page hit `0.02`

Conclusion: Graphify can improve retrieval coverage when used conservatively, but retrieval metrics alone cannot prove answer quality.

## 3. Goals

1. Measure retrieval quality and generation quality separately.
2. Block regressions where generation quality worsens despite retrieval improvement.
3. Preserve Graphify as an enrichment source only when confidence and provenance are sufficient.
4. Keep inference accumulator diagnostics available for trace/UI, but prevent diagnostic metadata from contaminating prompts.
5. Provide a single reproducible command/report that compares baseline vs enriched RAG on the Toscana case.

## 4. Non-Goals

- Rewriting the RAG engine.
- Changing Graphify upstream.
- Replacing the existing retrieval benchmark.
- Making live LLM tests part of the fast unit-test lane.
- Tuning the model prompt broadly beyond the regression mechanisms identified here.

## 5. Design

### 5.1 Two-Lane Evaluation

The quality gate has two independent lanes:

**Retrieval Lane**

- Uses the existing retrieval evaluation set and report structure.
- Tracks recall, precision, source page hit, graph source count, coverage score, missing facets, and graph path count.
- Compares at least:
  - dense+sparse baseline;
  - graph-safe enriched configuration;
  - graph-only diagnostic configuration.

**Generation Lane**

- Runs the real Toscana query through the backend and generator.
- Evaluates the final answer, not only sources.
- Uses deterministic settings where available: temperature `0`, stable fixture, fixed query, fixed tender scope.
- Produces structured failures when the answer contains contradictions, unsupported claims, or placeholder/value collisions.

### 5.2 Golden Toscana Case

The primary golden case is:

```text
riassumi la gara della regione toscana in tutti i dettagli con 1500 parole
```

The test uses the Regione Toscana fixture seeded through the normal backend path. If the backend, fixture, or LLM credentials are unavailable, the live golden test is skipped with an explicit reason. It must not silently pass as proof of quality.

Required runtime inputs:

- `TOSCANA_BACKEND_URL`, default `http://localhost:8000`
- `TOSCANA_ADMIN_USER`, default `admin@admin.com`
- `TOSCANA_ADMIN_PASSWORD`, required for live execution

### 5.3 Generation Assertions

The generated answer fails the gate if any of these conditions are true:

- A slot contains both a placeholder and a concrete value, for example `CIG non verificato` and `CIG B33988ECF0`.
- The output has too many blanket `non verificato` markers.
- `12 mesi` and `60 mesi` both appear without nearby qualifying context such as `fase`, `rinnovo`, `proroga`, `transitoria`, or `regime`.
- Sensitive claims appear in the answer but not in retrieved evidence:
  - `ACN`
  - `IaaS`
  - `PaaS`
  - `Self Managed`
  - `Fully Managed`
  - `5%`
  - `90%`
  - `95%`
  - `100%`

The sensitive-claim list is intentionally conservative. Additions require a test update and a short rationale.

### 5.4 Prompt Safety Boundary

The inference accumulator must expose two separate renderers:

- `build_for_trace(accumulator)`: full diagnostic trace for observability, UI, debugging, and persistence.
- `build_for_prompt(accumulator)`: prompt-safe context fragment with only high-confidence graph paths and no missing-coverage diagnostics.

The prompt-safe renderer must not include:

- `COVERAGE_START`
- `MISSING_COVERAGE_START`
- raw source trace blocks
- missing reasons
- confidence scores
- review-state Graphify relations

The trace renderer may include all of the above because it is not shown to the LLM.

### 5.5 Graphify Confidence Policy

Graphify-derived relations are split by use:

- `active`: may influence retrieval and prompt context if confidence is at or above `rag_graphify_min_active_confidence`.
- `review`: may be visible in trace/UI but must not enter prompt context.
- `discard`: ignored.

Default policy:

- `rag_graphify_min_active_confidence = 0.92`
- `rag_graphify_expose_review_in_prompt = false`
- ambiguous review disabled by default

Graphify recall losses from this policy are acceptable if generation factuality improves. Conservative grounding has priority over speculative coverage.

### 5.6 Report Artifact

Add an operational report command that writes a JSON artifact containing:

- git SHA
- timestamp
- backend URL
- fixture tender id
- query
- retrieval metrics for baseline and graph-safe
- generated answer
- sources used by the answer
- coverage payload
- trace id, when available
- generation assertions and pass/fail status
- unsupported sensitive claims
- placeholder/value collisions
- duration-coherence result

Suggested output path:

```text
backend/reports/rag-graphify-quality-gate-toscana.json
```

This report is the canonical evidence for “miglioramento” or “peggioramento”.

## 6. Implementation Plan Outline

1. Keep the current `test_rag_toscana_golden_regression.py` as the live generation gate.
2. Add a CLI/report wrapper, for example `app/utils/rag_graphify_quality_gate.py`.
3. Reuse `evaluate_retrieval_baseline()` for retrieval metrics.
4. Reuse the golden assertion helpers for answer validation.
5. Persist the full report JSON under `backend/reports/`.
6. Mark the old stubbed e2e as skipped because it is metrics-only and does not validate generation.
7. Document the command in the backend README or a short ops note.

## 7. Verification Strategy

Fast lane:

```bash
cd backend
.venv/bin/python -m pytest -q \
  tests/test_inference_accumulator_reconciliation.py \
  tests/test_inference_context_builder_prompt_filter.py \
  tests/test_graphify_adapter_policy.py \
  tests/test_rag_search_accumulator_integration.py

.venv/bin/python -m ruff check \
  app/rag/inference_accumulator.py \
  app/rag/inference_context_builder.py \
  app/rag/engine.py \
  app/rag/graphify_adapter.py
```

Live quality lane:

```bash
cd backend
TOSCANA_ADMIN_PASSWORD=... \
.venv/bin/python -m pytest -q -rs tests/test_rag_toscana_golden_regression.py
```

Operational report lane:

```bash
cd backend
TOSCANA_ADMIN_PASSWORD=... \
.venv/bin/python -m app.utils.rag_graphify_quality_gate \
  --out reports/rag-graphify-quality-gate-toscana.json
```

## 8. Acceptance Criteria

The work is accepted only when:

1. Fast lane tests pass.
2. Ruff passes on touched files.
3. Live Toscana golden test passes when required env vars are present.
4. The report JSON shows retrieval metrics and generation assertions in one artifact.
5. The report fails loudly if the answer repeats the observed 2/10 failure pattern.
6. Review-state or low-confidence Graphify relations do not appear in prompt-safe context.
7. Trace/UI still retain enough diagnostic information to explain what was retrieved and why.

## 9. Rollout

Phase 1: keep the gate manual and run it before merging Graphify/RAG changes.

Phase 2: run the fast lane in normal CI and the live lane on demand or nightly.

Phase 3: add more golden tenders only after the Toscana report is stable. Each new golden case must include a short failure rubric, not just a query string.

## 10. Report Storage Decision

Generated operational reports are not committed by default. They are written locally or uploaded as CI/PR artifacts. A report may be committed only when it is intentionally curated as a baseline fixture, and that commit must state why the snapshot is stable enough to version.
