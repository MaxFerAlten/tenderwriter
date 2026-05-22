# RAG Graphify Quality Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an operational RAG/Graphify quality gate that reports retrieval metrics and generated-answer regressions in one JSON artifact.

**Architecture:** Add a pure generation-quality evaluator under `app/services/` so tests and CLI can reuse the same rubric. Add a thin CLI under `app/utils/` that runs retrieval lanes, queries the live backend for the Toscana golden case, evaluates the final answer, and writes the combined report.

**Tech Stack:** Python 3.11+, pytest, httpx, existing `evaluate_retrieval_baseline()`, existing Toscana fixture seeding helper.

---

### Task 1: Generation Quality Evaluator

**Files:**
- Create: `backend/app/services/rag_generation_quality.py`
- Create: `backend/tests/test_rag_generation_quality.py`
- Modify: `backend/tests/test_rag_toscana_golden_regression.py`

- [ ] **Step 1: Write failing tests**

Create `backend/tests/test_rag_generation_quality.py` with tests that prove:

```python
def test_quality_report_detects_placeholder_value_collision() -> None:
    report = evaluate_generation_quality(
        "Il CIG non verificato e' CIG B33988ECF0.",
        evidence_corpus="CIG B33988ECF0",
    )
    assert not report.passed
    assert report.placeholder_value_collisions == ("cig",)
```

```python
def test_quality_report_detects_unsupported_sensitive_claim() -> None:
    report = evaluate_generation_quality(
        "Serve Qualificazione ACN e PaaS Fully Managed.",
        evidence_corpus="La gara riguarda CI/CD e vulnerability assessment.",
    )
    assert not report.passed
    assert report.unsupported_sensitive_claims == ("ACN", "PaaS", "Fully Managed")
```

```python
def test_quality_report_detects_unqualified_duration_conflict() -> None:
    report = evaluate_generation_quality(
        "La durata e' 60 mesi. La durata e' anche 12 mesi.",
        evidence_corpus="durata 60 mesi fase transitoria 12 mesi",
    )
    assert not report.passed
    assert report.duration_coherence["passed"] is False
```

```python
def test_quality_report_passes_grounded_answer() -> None:
    report = evaluate_generation_quality(
        "La gara ha CIG B33988ECF0 e importo € 5.999.723,60.",
        evidence_corpus="CIG B33988ECF0 importo € 5.999.723,60",
    )
    assert report.passed
    assert report.failures == ()
```

Run:

```bash
cd backend
.venv/bin/python -m pytest -q tests/test_rag_generation_quality.py
```

Expected before implementation: import error for `app.services.rag_generation_quality`.

- [ ] **Step 2: Implement evaluator**

Create `backend/app/services/rag_generation_quality.py` with:

```python
SLOT_PATTERNS = {
    "cig": (...),
    "importo": (...),
    "id_procedura": (...),
    "sede": (...),
}

SENSITIVE_CLAIMS = ("ACN", "IaaS", "PaaS", "Self Managed", "Fully Managed", "5%", "90%", "95%", "100%")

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
```

Implement:

```python
def retrieved_corpus_from_sources(sources: Sequence[Mapping[str, object]]) -> str
def evaluate_generation_quality(answer: str, evidence_corpus: str, *, max_unverified_markers: int = 3) -> GenerationQualityReport
def assert_generation_quality(answer: str, evidence_corpus: str) -> None
```

`assert_generation_quality()` raises `AssertionError` with joined failure messages.

- [ ] **Step 3: Rewire live golden test**

Modify `backend/tests/test_rag_toscana_golden_regression.py`:

```python
from app.services.rag_generation_quality import (
    assert_generation_quality,
    retrieved_corpus_from_sources,
)
```

Replace local assertion helper calls with:

```python
evidence_corpus = retrieved_corpus_from_sources(response.get("sources") or [])
assert_generation_quality(output, evidence_corpus)
```

Also send the correct RAG API field:

```python
"query": QUERY,
"mode": "qa",
"route_key": "tender",
"temperature": 0.0,
```

- [ ] **Step 4: Verify and commit**

Run:

```bash
cd backend
.venv/bin/python -m pytest -q tests/test_rag_generation_quality.py tests/test_rag_toscana_golden_regression.py
.venv/bin/python -m ruff check app/services/rag_generation_quality.py tests/test_rag_generation_quality.py tests/test_rag_toscana_golden_regression.py
```

Expected: generation-quality tests pass; live Toscana test may skip when `TOSCANA_ADMIN_PASSWORD` is absent.

Commit:

```bash
git add backend/app/services/rag_generation_quality.py backend/tests/test_rag_generation_quality.py backend/tests/test_rag_toscana_golden_regression.py
git commit -m "test(rag): extract generation quality gate checks"
```

### Task 2: Operational Quality Gate CLI

**Files:**
- Create: `backend/app/utils/rag_graphify_quality_gate.py`
- Create: `backend/tests/test_rag_graphify_quality_gate_cli.py`

- [ ] **Step 1: Write failing tests**

Create `backend/tests/test_rag_graphify_quality_gate_cli.py` with:

```python
def test_build_parser_reads_defaults() -> None:
    args = build_parser().parse_args(["--admin-password", "secret", "--tender-id", "42"])
    assert args.backend_url == "http://localhost:8000"
    assert args.tender_id == 42
```

```python
def test_build_report_combines_retrieval_generation_and_quality() -> None:
    response = {
        "answer": "La gara ha CIG B33988ECF0.",
        "sources": [{"text": "CIG B33988ECF0"}],
        "coverage": {"score": 1.0},
        "trace_id": 9,
    }
    report = build_quality_gate_payload(
        git_sha="abc123",
        backend_url="http://backend",
        tender_id=42,
        query="q",
        retrieval_reports={"dense_sparse": {"recall_at_k": 0.5}, "graph_safe": {"recall_at_k": 0.7}},
        response=response,
    )
    assert report["generation_quality"]["passed"] is True
    assert report["retrieval"]["graph_safe"]["recall_at_k"] == 0.7
    assert report["trace_id"] == 9
```

Run:

```bash
cd backend
.venv/bin/python -m pytest -q tests/test_rag_graphify_quality_gate_cli.py
```

Expected before implementation: import error for `app.utils.rag_graphify_quality_gate`.

- [ ] **Step 2: Implement CLI helpers**

In `backend/app/utils/rag_graphify_quality_gate.py`, implement:

```python
QUERY = "riassumi la gara della regione toscana in tutti i dettagli con 1500 parole"

def build_parser() -> argparse.ArgumentParser
def git_sha() -> str
def build_quality_gate_payload(...) -> dict[str, object]
async def run_retrieval_lanes(args: argparse.Namespace) -> dict[str, object]
def login(backend_url: str, admin_user: str, admin_password: str) -> str
def resolve_tender_id(args: argparse.Namespace) -> int
def query_backend(args: argparse.Namespace, tender_id: int, token: str) -> dict[str, object]
async def run(args: argparse.Namespace) -> int
def main(argv: Sequence[str] | None = None) -> int
```

`run_retrieval_lanes()` uses `HybridRAGEngine` and `evaluate_retrieval_baseline()` for:

- `dense_sparse`: `{"dense": True, "sparse": True, "graph": False}`
- `graph_safe`: `{"dense": True, "sparse": True, "graph": True}` with safe weights
- `graph_only`: `{"dense": False, "sparse": False, "graph": True}` for diagnostics

`query_backend()` posts to `/api/rag/query` with:

```python
{
    "query": args.query,
    "mode": "qa",
    "route_key": "tender",
    "tender_id": tender_id,
    "temperature": 0.0,
    "top_k": args.top_k,
    "retrieval_top_k": args.top_k,
    "retrievers": {"dense": True, "sparse": True, "graph": True},
}
```

- [ ] **Step 3: Verify and commit**

Run:

```bash
cd backend
.venv/bin/python -m pytest -q tests/test_rag_graphify_quality_gate_cli.py tests/test_rag_generation_quality.py
.venv/bin/python -m ruff check app/utils/rag_graphify_quality_gate.py tests/test_rag_graphify_quality_gate_cli.py
```

Commit:

```bash
git add backend/app/utils/rag_graphify_quality_gate.py backend/tests/test_rag_graphify_quality_gate_cli.py
git commit -m "feat(rag): add graphify quality gate report cli"
```

### Task 3: Documentation and Final Verification

**Files:**
- Modify: `backend/tests/fixtures/toscana/README.md`

- [ ] **Step 1: Document command**

Append:

```markdown
## Quality Gate Report

Run the operational before/after report from `backend/`:

```bash
TOSCANA_ADMIN_PASSWORD=... \
.venv/bin/python -m app.utils.rag_graphify_quality_gate \
  --out reports/rag-graphify-quality-gate-toscana.json
```

Generated reports are local/CI artifacts and are not committed by default.
```

- [ ] **Step 2: Run final verification**

Run:

```bash
cd backend
.venv/bin/python -m pytest -q \
  tests/test_rag_generation_quality.py \
  tests/test_rag_graphify_quality_gate_cli.py \
  tests/test_rag_toscana_golden_regression.py \
  tests/test_inference_accumulator_reconciliation.py \
  tests/test_inference_context_builder_prompt_filter.py \
  tests/test_graphify_adapter_policy.py \
  tests/test_rag_search_accumulator_integration.py

.venv/bin/python -m ruff check \
  app/services/rag_generation_quality.py \
  app/utils/rag_graphify_quality_gate.py \
  tests/test_rag_generation_quality.py \
  tests/test_rag_graphify_quality_gate_cli.py \
  tests/test_rag_toscana_golden_regression.py
```

Expected: unit tests pass; live test skips without `TOSCANA_ADMIN_PASSWORD`.

- [ ] **Step 3: Update Graphify and commit**

Run:

```bash
graphify update .
```

Commit:

```bash
git add backend/tests/fixtures/toscana/README.md
git commit -m "docs(rag): document graphify quality gate report"
```
