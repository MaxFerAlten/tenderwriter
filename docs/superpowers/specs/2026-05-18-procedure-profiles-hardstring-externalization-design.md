# procedure_profiles.py Hard-String Externalization + Guard — Design

**Date:** 2026-05-18
**Status:** Approved (design approved by user; eager import-time build approved)
**Branch context:** `hardstring-audit`; follows the completed engine/generator
hard-string audit (`docs/superpowers/specs/2026-05-17-engine-generator-hardstring-audit-design.md`)
and the merged RAG decontamination work (`main` @ `641485f`).

## Problem

`backend/app/rag/procedure_profiles.py` defines the `ProcedureProfile`
dataclass, a `_REGISTRY`, and resolver/merge functions. The
`OSCAT_SCT_TOSCANA_PROFILE` constant hard-codes the entire tender-instance
string payload in Python:

- `_OSCAT_ANCHORS` / `_SCT_ANCHORS` — 22 lexical anchor tokens (fed into
  `procedure_anchors={"OSCAT": ..., "SCT": ...}`).
- `contamination_markers` — 12 regex fragments.
- `identity_markers` — 11 regex fragments.
- `address_patterns` — 1 regex fragment.
- `critical_coverage_queries_it` / `_en` — 9 + 9 natural-language retrieval
  queries (the only genuinely bilingual group).
- `graph_query_terms` — 3 tokens.
- `activation_anchors` — 6 tokens.

The engine/generator audit explicitly scoped these out (it covered only
`engine.py` / `generator.py`). The decontamination work already established
the externalization pattern for lexical + regex token groups
(`guardrail-lexicon.md`, `guardrail-patterns.md`, `retrieval-critical-coverage.md`)
via the `internal_prompting.py` loaders. This work applies that same pattern
to the OSCAT/SCT profile payload.

## Locked scope decisions (user-approved during brainstorming)

1. **Scope:** full payload — all 8 string-payload groups move to assets. Only
   the dataclass, `_REGISTRY` wiring, and resolver logic stay in Python.
2. **Asset layout:** one dedicated per-profile asset
   (`internalprompting/{it,en}/profiles/oscat-sct-toscana.md`), all groups
   inside it. Scales for future tender-instance profiles (one file = one
   profile, mirrors `_REGISTRY`).
3. **Guard:** ship a dedicated scoped AST guard test (profile construction may
   not pass string-literal collections) **plus** a golden parity test
   (asset-built profile byte-equals the pre-move literals). The existing
   `test_no_hardcoded_user_text.py` heuristics would exempt these strings
   (short / regex / technical), so a separate guard is required.
4. **Hydration:** eager build at module import (keeps `_REGISTRY` /
   `OSCAT_SCT_TOSCANA_PROFILE` as module constants exactly like today's
   literals; fail-loud on a missing asset).
5. **Zero behavior change:** the rebuilt profile must byte-equal today's
   literals, including tuple order and regex-alternation order (both are
   behavior-load-bearing in the localization overlay).

## Principle (matches existing project convention)

Externalize **string payload members** only. Keep the **structural skeleton**
in Python: `profile_id`, `kind`, `enabled_by_default`, the canonical label
keys and their order (`"OSCAT"`, `"SCT"`), and the mapping of which asset
group feeds which field. This mirrors the rule already stated in
`guardrail-lexicon.md`: *"Canonical procedure labels and theme keys remain
defined in code (via the active procedure profiles); only the lexical members
are externalized here."* The skeleton is not "hard-coded strings" in the sense
flagged — the 22 anchors / 24 regex / 18 NL queries / 9 terms are, and those
move.

## Components

### 1. Assets — `internalprompting/{it,en}/profiles/oscat-sct-toscana.md`

The existing `load_keyword_group(asset, group, language=, root=)` already
resolves `asset_name` to `{base}/{language}/{asset_name}.md`, so a subdir
asset name (`"profiles/oscat-sct-toscana"`) works with **no loader change**.

Sections use the existing `## Group` heading + `- bullet` convention parsed by
`load_keyword_group`:

```
## Procedure Anchors OSCAT      (lexical — it body == en body)
## Procedure Anchors SCT        (lexical — it body == en body)
## Contamination Markers        (regex   — it body == en body)
## Identity Markers             (regex   — it body == en body)
## Address Patterns             (regex   — it body == en body)
## Critical Coverage Queries    (NL — it body != en body)   ← only bilingual group
## Graph Query Terms            (it body == en body)
## Activation Anchors           (it body == en body)
```

Header prose states the it/en parity rule (verbatim convention from
`guardrail-lexicon.md`: lexical/regex bodies are identical across `it/` and
`en/` because they match Italian tender text regardless of UI language; only
the header prose differs). The two `Procedure Anchors <LABEL>` sections build
the `procedure_anchors` dict; section order = label order, preserving
`main_label` / `referenced_label`.

### 2. Hydration — `build_profile_from_asset(...)` in `procedure_profiles.py`

A thin builder loads each group via `load_keyword_group`:

- `Critical Coverage Queries` loaded twice — `language="it"` →
  `critical_coverage_queries_it`, `language="en"` → `critical_coverage_queries_en`.
- All language-agnostic groups loaded once with `language="it"` (canonical;
  parity test enforces it==en bodies for these).

The builder assembles a `ProcedureProfile` from the in-code skeleton
(`profile_id`, `kind`, `enabled_by_default`, label order) plus the loaded
payload. `OSCAT_SCT_TOSCANA_PROFILE` and `_REGISTRY` remain module-level
constants, constructed via the builder at import instead of from literals.

**Cache-split is untouched.** Per the `ProcedureProfile` docstring and
`localization.py` comments, localized bundles are cached on `language` only
and the active-profile overlay is applied OUTSIDE the cached layer because
profiles are unhashable. The profile object holds *both* languages and is the
unhashable thing passed into the uncached overlay — it is NOT the
language-cached bundle layer. Building it from assets changes nothing in
`resolve_active_profiles`, `active_*`, or the localization overlay.

Eager import-time build: a missing/empty asset makes the loader raise
`ValueError`, failing the RAG package import loudly — same severity and
fail-loud posture as the engine-messages assets. The asset ships in-package
next to the module (`internalprompting/` is already resolved by
`internal_prompting._internal_prompting_root()`), so a missing asset is a
broken build artifact and should fail loud.

### 3. `backend/tests/test_profile_asset_parity.py`

Golden snapshot: the exact current tuples and `procedure_anchors` dict, frozen
verbatim in the test file (copied from `procedure_profiles.py` before the move,
so the snapshot is asset-independent). Assert
`build_profile_from_asset("oscat_sct_toscana")` (and the resulting
`_REGISTRY["oscat_sct_toscana"]`) equals the snapshot for all 8 payload fields
**including ordering**, for both `critical_coverage_queries_it` and `_en`.
Also assert the non-bilingual groups load byte-identically from `it/` and
`en/`.

### 4. `backend/tests/test_no_hardcoded_profile_strings.py`

AST-parse `backend/app/rag/procedure_profiles.py` (resolved relative to repo
root; container workdir `/app` ⇒ `app/rag/procedure_profiles.py`):

- For every `ProcedureProfile(...)` Call, the 8 payload kwargs
  (`procedure_anchors`, `contamination_markers`, `identity_markers`,
  `address_patterns`, `critical_coverage_queries_it`,
  `critical_coverage_queries_en`, `graph_query_terms`, `activation_anchors`)
  must each be a `Call` to the builder/loader, or a `Name` bound to such a
  call — **never** a literal `Tuple`/`List`/`Dict`/str-`Constant` collection.
  An empty `()` literal is allowed (BASE profile / dataclass defaults).
- Structural kwargs (`profile_id`, `kind`, `enabled_by_default`) may be
  literals.
- Module-level string-collection constants of the
  `_NAME_ANCHORS = ("lit", ...)` shape (an `Assign` whose value is a
  `Tuple`/`List` containing ≥1 str `Constant`) are forbidden.
- Residual offenders must be a subset of
  `ALLOWLIST: frozenset[tuple[str, str]]` (seeded empty), each preceded by a
  one-line justification comment. Assertion: `assert not (flagged - ALLOWLIST)`;
  failure message lists each offender as `path:lineno: <text[:120]!r>` plus
  remediation guidance ("externalize into
  `internalprompting/{it,en}/profiles/*.md`, or add to ALLOWLIST with a
  justification comment").
- Stale-allowlist guard: every ALLOWLIST entry must still be found in source,
  so the allowlist cannot rot silently (same shape as the engine/generator
  spec).
- The test must PASS at commit time with the empty seeded allowlist (proving
  the file is clean after the move).

### 5. CI wiring (best-effort)

Append `tests/test_profile_asset_parity.py` and
`tests/test_no_hardcoded_profile_strings.py` to the `Pytest smoke` list in
`.github/workflows/backend-ci.yml`. **Known limitation:** `.github` is
gitignored in this repository, so the workflow edit is applied on disk but
uncommittable here; the tests still execute in any local or full `pytest`
run. Documented, not forced.

## Data flow

Import-time: `procedure_profiles.py` calls `build_profile_from_asset` →
`load_keyword_group` reads `internalprompting/{it,en}/profiles/oscat-sct-toscana.md`
→ assembles `ProcedureProfile` → registered in `_REGISTRY`. Runtime
(`resolve_active_profiles`, `active_*`, localization overlay,
`graph_retriever`) is byte-behavior-identical to the pre-move literal path —
no runtime code-path change.

## Error handling

- Missing/empty asset group → `load_keyword_group` raises `ValueError` →
  import fails loud (intentional; a missing in-package asset is a broken
  build).
- Parity test: any field mismatch (value or order) fails with a field-level
  diff.
- Guard test: parse error of the target file → test ERRORs (surfaces the real
  problem; not swallowed). Stale allowlist entry → guard fails.

## Testing strategy

- Parity test is the zero-behavior-change proof; must pass at commit time.
- Guard test self-validating; must pass with empty allowlist and fail on an
  injected synthetic literal payload (proven once during implementation).
- No-regression matrix (must remain green, unchanged): `test_procedure_profiles`,
  `test_rag_profile_decontamination`, `test_rag_critical_coverage`,
  `test_localization_parity`, `test_rag_procedure_guardrails`,
  `test_planningcoverage`.
- Test invocation in this environment: `docker exec tw-backend pytest` is
  broken; run via `python3 -m pytest` after `docker cp`-ing the tests into the
  container (project-specific gotcha).

## File structure

- **Create:** `backend/app/rag/internalprompting/it/profiles/oscat-sct-toscana.md`
- **Create:** `backend/app/rag/internalprompting/en/profiles/oscat-sct-toscana.md`
- **Create:** `backend/tests/test_profile_asset_parity.py`
- **Create:** `backend/tests/test_no_hardcoded_profile_strings.py`
- **Modify:** `backend/app/rag/procedure_profiles.py` (add `build_profile_from_asset`;
  replace literal payload with builder call; drop `_OSCAT_ANCHORS` /
  `_SCT_ANCHORS` literal constants).
- **Modify (best-effort, uncommittable):** `.github/workflows/backend-ci.yml`.

## Risks & mitigations

- **Ordering drift** (tuple / regex-alternation order is behavior-load-bearing
  in the localization overlay) → parity test asserts order, not just set
  membership.
- **it/en body divergence** for non-bilingual groups → parity test asserts
  byte-identical `it`/`en` load for those groups; header prose documents the
  rule.
- **Import-time fragility** (eager build can fail the whole RAG import) →
  accepted and intentional (fail-loud matches engine-messages posture); asset
  ships in-package so "missing" == broken build.
- **Cache-split regression** → no change to the cached-bundle / uncached-overlay
  split; the profile object's construction source is the only thing that
  changes. No-regression matrix covers the overlay paths.
- **Prior incident (data loss):** subagent execution must keep the
  path-scoped-git-ops safety rules; edits are minimal and reviewed.

## Non-goals (YAGNI)

- No `internal_prompting.py` loader-mechanism change (subdir asset names
  already work).
- No new i18n / YAML layer.
- No change to `resolve_active_profiles` / `active_*` / localization overlay
  architecture.
- No externalization of the structural skeleton / canonical labels.
- BASE profile untouched (it has no payload).
- No repo-wide scanner (scoped to this one file + its assets).

## Definition of Done

1. Both `oscat-sct-toscana.md` assets created (it + en), it==en bodies for the
   7 non-bilingual groups, distinct bodies for Critical Coverage Queries.
2. `procedure_profiles.py` builds the profile from assets; no literal payload
   collections remain; `_OSCAT_ANCHORS` / `_SCT_ANCHORS` removed.
3. `test_profile_asset_parity.py` passes (byte + order equality vs frozen
   golden, it + en).
4. `test_no_hardcoded_profile_strings.py` passes with empty allowlist and is
   proven to fail on an injected synthetic literal payload; stale-allowlist
   guard active.
5. No-regression matrix unchanged and green.
6. CI lines added on disk (noted uncommittable).
