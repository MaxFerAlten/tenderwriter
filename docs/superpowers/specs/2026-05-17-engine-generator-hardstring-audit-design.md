# engine.py / generator.py Hard-Coded User-Text Audit & Guard — Design

**Date:** 2026-05-17
**Status:** Approved (design + classification policy approved by user)
**Branch context:** follows the completed RAG decontamination work (merged to `main` @ `641485f`).

## Problem / Premise correction

The user observed "many hard-coded values" in `backend/app/rag/engine.py` (3099 LOC) and
`backend/app/rag/generator.py` (1183 LOC) and asked to externalize them into
`backend/app/rag/internalprompting/{it,en}` like prior work.

Recon finding (drives the whole scope): **user-facing natural-language strings in
these two files are already externalized** by the prior R1–R15 localization +
decontamination work — engine.py has 52 `internalprompting`/message-loader calls;
generator.py uses `get_generator_messages`. An exhaustive grep for *remaining*
user-facing NL literals found only:

- `engine.py` ~3024 & ~3034: `raise RuntimeError("HybridRAG Engine not initialized yet.")`
  — an internal pre-initialization programmer-state guard (only reachable as a bug if
  `query`/`query_stream` is called before init). Not surfaced to the end user or the LLM.
- `generator.py`: `context="Llama server retry"`, `context="Llama streaming generation
  failed"`, `context="Ollama streaming generation failed"` — diagnostic/log context
  labels (not user-facing).

The "many hard-coded values" the user sees are the **excluded categories**:
docstrings, `logger.*` messages (46 in engine), load-bearing regex/markers
(49 in engine — `CLAUDE.md` explicitly warns these are load-bearing for output
quality), and technical tokens.

## Locked scope decisions (user-approved during brainstorming)

1. **Scope:** user-facing NL only. EXCLUDE load-bearing regex/markers, operator
   `logger` messages, docstrings, technical codes.
2. **Bilingual:** any externalized string gets proper Italian + English; default
   language must reproduce today's exact output (zero behavior change for the
   current default).
3. **Guard:** ship a permanent **scoped** pytest audit (engine.py + generator.py
   only), blocking, with an explicit allowlist for intentionally-retained
   technical strings.
4. **Goal (re-scoped after recon):** "Thorough audit + guard only" — exhaustively
   classify, move any real straggler, ship the guard that locks the good state.
5. **Audit mechanism:** Approach A — structural AST exemptions + a tiny curated
   set-membership allowlist (no inline source markers, no line-number-coupled
   allowlist).
6. **Classification policy (explicitly approved):** internal programmer-state
   exceptions and log-context labels are **technical → allowlisted / structurally
   exempt, NOT externalized**. This keeps scope honest and yields zero behavior
   change.

## Goal

Lock in the already-externalized state: produce a committed, enumerated
classification of every string literal in `engine.py`/`generator.py`; externalize
any literal that review classifies as genuinely user/LLM-facing (expected: none);
ship a permanent scoped AST audit test that fails CI on new hard-coded
user-facing NL in those two files.

## Non-goals (YAGNI)

- No change to load-bearing regex / prompt-leakage sanitization sets.
- No externalization of docstrings or `logger` messages (excluded by scope).
- No repo-wide scanner (the original document's strict AST-everywhere version is
  a separate future workstream; this is scoped to 2 files).
- No new YAML i18n layer; reuse existing `internalprompting` loaders only.

## Components

### 1. Classification pass (analysis artifact)

Enumerate every `ast.Constant(str)` in both files; assign each to exactly one
bucket and record it in the spec/PR description as evidence:

- **user_facing_nl** → externalize (existing `engine-messages.md` /
  `generator-messages.md` it+en + their `get_*_messages(language)` cached
  loaders, `required(key)` accessor pattern). Expected count: 0.
- **internal_exception** (e.g. the two `RuntimeError`s) → allowlisted, not moved.
- **log_context** (`logger.*` args / `context=` diagnostic labels) → exempt.
- **regex** (`re.*` args, `rf"..."` used in pattern construction) → exempt.
- **technical_token** (no whitespace, URL/path/MIME/header/format-only,
  ALL_CAPS-bound constant) → exempt.
- **docstring** → exempt.

If review reclassifies any literal as **user_facing_nl**, it is moved: add a key
to the relevant `*-messages.md` (it + en, proper translation), replace the
literal with `get_<engine|generator>_messages(<language>).<key>`. For a literal
raised before request-language is known, use `default_language()` (the existing
module-level pattern). Zero-behavior-change requirement: under the current
default language the emitted text must byte-equal the pre-change literal; if a
faithful translation would change the default-language text, the literal is
instead classified internal/allowlisted (do not silently change observable
output).

### 2. `backend/tests/test_no_hardcoded_user_text.py`

- `TARGET_FILES = ["backend/app/rag/engine.py", "backend/app/rag/generator.py"]`
  (resolved relative to repo root; container workdir `/app` ⇒ `app/rag/...`).
- Parse each with `ast`; walk nodes.
- **Structural exemptions:**
  - Module / `ClassDef` / `FunctionDef` / `AsyncFunctionDef` docstrings
    (first-statement `Expr(Constant(str))`; use `ast.get_docstring`).
  - `Constant(str)` that is a positional/keyword arg of a call whose func is
    `logger.<debug|info|warning|error|exception>` or whose keyword is
    `context=` in an error/log helper.
  - `Constant(str)` arg of `re.<compile|sub|search|match|findall|split>`;
    any `JoinedStr`/`Constant` whose enclosing assignment target name ends in
    `_RE`/`_PATTERN`/`_PATTERNS` or is ALL_CAPS.
  - String with no whitespace, or matching technical patterns:
    `^[\w./:\-]+$`, URL (`^https?://`), `^/`, MIME (`^[\w.-]+/[\w.+-]+$`),
    format-only (`^\{[\w.]+\}$`), `/v1`, known header names.
  - Strings shorter than 3 non-space chars.
- **Residual flagged set** must be a subset of `ALLOWLIST: frozenset[tuple[str,str]]`
  of `(relpath, normalized_text)` entries, each preceded by a one-line
  justification comment. Seed entry: the two
  `("backend/app/rag/engine.py", "HybridRAG Engine not initialized yet.")`
  (single normalized entry; dedup).
- Assertion: `assert not (flagged - ALLOWLIST)`, failure message lists each
  offender as `path:lineno: <text[:120]!r>` plus remediation guidance
  ("externalize into internalprompting it/en, or add to ALLOWLIST with a
  justification comment").
- The test must currently PASS with the seeded allowlist (proving the two files
  are clean modulo the documented internal guard).

### 3. CI wiring (best-effort)

Append `tests/test_no_hardcoded_user_text.py` to the `Pytest smoke` list in
`.github/workflows/backend-ci.yml`. **Known limitation:** `.github` is
gitignored in this repository (same as `docs/`), so the workflow edit is
applied on disk but uncommittable here; the test still executes in any local or
full `pytest` run. Documented, not forced.

## Data flow

Static analysis only. No runtime code path changes in the expected (empty
move-list) outcome. If a straggler is reclassified user-facing and moved,
runtime resolves it through the existing cached `get_*_messages(language)`
loader — no new mechanism.

## Error handling

- Audit test: on parse error of a target file → test ERRORs (surfaces the real
  problem; do not swallow).
- Allowlist drift: an allowlisted literal that no longer exists in source →
  the test additionally asserts no **stale** allowlist entries (every allowlist
  tuple must still be found in its file), so the allowlist cannot rot silently.

## Testing strategy

- The audit test is self-validating: it must pass at commit time with the
  seeded allowlist.
- Regression safety: run the established no-regression matrix; with an empty
  move-list there is no runtime change, so it must remain identical
  (engine/generator import smoke + the decon matrix).
- If any literal is moved: add/extend a parity assertion that
  `get_<engine|generator>_messages("it"|"en").<key>` resolves and that the
  default-language value equals the original literal.

## File structure

- **Create:** `backend/tests/test_no_hardcoded_user_text.py`
- **Modify (only if review reclassifies a literal as user-facing — expected
  none):** `backend/app/rag/internalprompting/{it,en}/engine-messages.md` (and
  the `EngineMessages` dataclass / `get_engine_messages` in `localization.py`),
  and/or generator equivalents; `backend/app/rag/engine.py` /
  `backend/app/rag/generator.py` call sites.
- **Modify (best-effort, uncommittable):** `.github/workflows/backend-ci.yml`.

## Risks & mitigations

- **Heuristic false-positives** on the load-bearing files → mitigated by broad
  structural exemptions + curated allowlist; tuned once during implementation
  against the real AST.
- **Touching load-bearing regex** → explicitly out of scope; regex is an
  exemption category, never moved.
- **Prior incident (data loss):** subagent execution must keep the
  path-scoped-git-ops safety rules; `engine.py`/`generator.py` are now clean and
  in-scope to read, but edits (if any) are minimal and reviewed.

## Definition of Done

1. Committed enumerated classification of every flagged literal in both files.
2. `test_no_hardcoded_user_text.py` exists, passes with the seeded+justified
   allowlist, and fails on an injected synthetic user-facing literal (proven).
3. Stale-allowlist guard active (no rot).
4. Any reclassified user-facing literal moved with zero default-language
   behavior change + parity assertion (expected: none).
5. No load-bearing regex/log/docstring externalized.
6. No-regression matrix unchanged/green.
7. CI line added on disk (noted uncommittable).
