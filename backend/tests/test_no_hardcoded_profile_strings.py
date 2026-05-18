from __future__ import annotations

import ast
import pathlib

# tests/ -> backend/ (local) or /app (container). TARGET is relative to it.
REPO_ROOT = pathlib.Path(__file__).resolve().parents[1]
TARGET_REL = "app/rag/procedure_profiles.py"

PAYLOAD_KWARGS = {
    "procedure_anchors", "contamination_markers", "identity_markers",
    "address_patterns", "critical_coverage_queries_it",
    "critical_coverage_queries_en", "graph_query_terms",
    "activation_anchors",
}

# (relpath, offender_text) pairs intentionally retained. Each entry MUST be
# preceded by a one-line justification comment. Seeded empty: the file is
# clean after externalization.
ALLOWLIST: frozenset[tuple[str, str]] = frozenset()


def _is_call(node: ast.AST) -> bool:
    return isinstance(node, ast.Call)


def _payload_ok(node: ast.AST) -> bool:
    # Allowed: empty collection literal; a loader Call; a Dict whose every
    # value is a loader Call (the procedure_anchors case). Anything holding a
    # str Constant as an element / Dict value is a hard-coded payload.
    if isinstance(node, (ast.Tuple, ast.List)) and not node.elts:
        return True
    if isinstance(node, ast.Dict):
        return bool(node.values) is False or all(
            _is_call(v) for v in node.values
        )
    return _is_call(node)


def find_offenders(path) -> list[tuple[str, int, str]]:
    src = pathlib.Path(path).read_text(encoding="utf-8")
    tree = ast.parse(src)
    offenders: list[tuple[str, int, str]] = []

    # 1. ProcedureProfile(...) payload kwargs must be loader-built.
    for n in ast.walk(tree):
        if (
            isinstance(n, ast.Call)
            and isinstance(n.func, ast.Name)
            and n.func.id == "ProcedureProfile"
        ):
            for kw in n.keywords:
                if kw.arg in PAYLOAD_KWARGS and not _payload_ok(kw.value):
                    seg = ast.get_source_segment(src, kw.value) or ""
                    offenders.append(
                        (TARGET_REL, kw.value.lineno,
                         f"{kw.arg}={seg[:120]}")
                    )

    # 2. No module-level string-collection constants (the old
    #    _OSCAT_ANCHORS / _SCT_ANCHORS shape).
    for n in tree.body:
        if isinstance(n, ast.Assign) and isinstance(
            n.value, (ast.Tuple, ast.List)
        ):
            if any(
                isinstance(e, ast.Constant) and isinstance(e.value, str)
                for e in n.value.elts
            ):
                tgt = n.targets[0]
                name = tgt.id if isinstance(tgt, ast.Name) else "<assign>"
                offenders.append(
                    (TARGET_REL, n.lineno,
                     f"module-level string collection {name}")
                )
    return offenders


def test_no_hardcoded_profile_strings():
    offenders = find_offenders(REPO_ROOT / TARGET_REL)
    flagged = frozenset((r, t) for r, _, t in offenders)
    extra = flagged - ALLOWLIST
    assert not extra, (
        "Hard-coded profile strings found. Externalize into "
        "internalprompting/{it,en}/profiles/*.md, or add to ALLOWLIST "
        "with a justification comment:\n"
        + "\n".join(
            f"{r} L{ln}: {t}" for r, ln, t in offenders if (r, t) in extra
        )
    )
    stale = ALLOWLIST - flagged
    assert not stale, f"Stale ALLOWLIST entries (not in source): {sorted(stale)}"


def test_guard_detects_injected_literal(tmp_path):
    poisoned = tmp_path / "poisoned.py"
    poisoned.write_text(
        "class ProcedureProfile: pass\n"
        "P = ProcedureProfile(profile_id='x', kind='base', "
        "activation_anchors=('oscat', 'sct'))\n",
        encoding="utf-8",
    )
    offenders = find_offenders(poisoned)
    assert any("activation_anchors" in t for _, _, t in offenders)


def test_guard_allows_loader_built_dict(tmp_path):
    ok = tmp_path / "ok.py"
    ok.write_text(
        "class ProcedureProfile: pass\n"
        "def grp(n, language='it'): return ()\n"
        "P = ProcedureProfile(profile_id='x', kind='base', "
        "procedure_anchors={'OSCAT': grp('a'), 'SCT': grp('b')}, "
        "contamination_markers=grp('c'))\n",
        encoding="utf-8",
    )
    assert find_offenders(ok) == []


def test_guard_detects_module_level_literal(tmp_path):
    poisoned = tmp_path / "modlevel.py"
    poisoned.write_text(
        "class ProcedureProfile: pass\n"
        "_BAD = ('oscat', 'sct')\n",
        encoding="utf-8",
    )
    offenders = find_offenders(poisoned)
    assert any("module-level" in t for _, _, t in offenders)
