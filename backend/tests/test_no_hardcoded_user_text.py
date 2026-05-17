# backend/tests/test_no_hardcoded_user_text.py
"""Scoped guard: no NEW hard-coded user/LLM-facing natural-language strings in
engine.py / generator.py. See docs/superpowers/specs/2026-05-17-engine-generator
-hardstring-audit-design.md. Detector is structural; the 33 intentionally-retained
internal/technical literals are explicitly allowlisted with justification."""

from __future__ import annotations

import ast
import pathlib

# backend/tests/this_file -> parents[1] == backend/
REPO_BACKEND = pathlib.Path(__file__).resolve().parents[1]
TARGET_FILES = ("app/rag/engine.py", "app/rag/generator.py")

_LOGGER_CALL_NAMES = {
    "debug", "info", "warning", "warn", "error", "exception", "critical",
    "get_logger", "bind", "msg",
}
_REGEX_CALL_NAMES = {
    "compile", "sub", "subn", "search", "match", "fullmatch",
    "findall", "finditer", "split", "escape",
}
_TECH_PREFIX = ("http://", "https://", "/", "./", "../")


def _normalize(value: str) -> str:
    return " ".join(value.split())


def _docstring_constant_ids(tree: ast.AST) -> set[int]:
    out: set[int] = set()
    for node in ast.walk(tree):
        if isinstance(
            node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)
        ) and (
            node.body
            and isinstance(node.body[0], ast.Expr)
            and isinstance(node.body[0].value, ast.Constant)
            and isinstance(node.body[0].value.value, str)
        ):
            out.add(id(node.body[0].value))
    return out


def _call_arg_constant_ids(tree: ast.AST, names: set[str]) -> set[int]:
    out: set[int] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            fn = node.func
            nm = (
                fn.attr
                if isinstance(fn, ast.Attribute)
                else (fn.id if isinstance(fn, ast.Name) else "")
            )
            if nm in names:
                for arg in list(node.args) + [kw.value for kw in node.keywords]:
                    for sub in ast.walk(arg):
                        if isinstance(sub, ast.Constant) and isinstance(
                            sub.value, str
                        ):
                            out.add(id(sub))
    return out


def _is_technical(value: str) -> bool:
    sv = value.strip()
    if len(sv) < 3 or " " not in sv:
        return True
    if sv.startswith(_TECH_PREFIX):
        return True
    return sv.replace(" ", "").replace("_", "").isupper()


def find_hardcoded_user_text(source: str) -> list[tuple[int, str]]:
    """Return (lineno, value) for string Constants that look like user/LLM-facing
    natural language after structural exemptions. Pure; unit-testable."""
    tree = ast.parse(source)
    skip = (
        _docstring_constant_ids(tree)
        | _call_arg_constant_ids(tree, _LOGGER_CALL_NAMES)
        | _call_arg_constant_ids(tree, _REGEX_CALL_NAMES)
    )
    flagged: list[tuple[int, str]] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            if id(node) in skip:
                continue
            if _is_technical(node.value):
                continue
            flagged.append((node.lineno, node.value))
    return flagged


# Each entry is (relpath, normalized_text). Grouped + justified. These are
# intentionally retained internal/technical strings — NOT user/LLM-facing.
ALLOWLIST: frozenset[tuple[str, str]] = frozenset(
    {
        # engine.py — internal anonymizer-path exception/diagnostic messages.
        # Operator-facing only; never returned to the end user or sent to the LLM.
        ("app/rag/engine.py", "anonymizer request failed"),
        ("app/rag/engine.py", "anonymizer url is not configured"),
        ("app/rag/engine.py", "anonymizer circuit is open"),
        ("app/rag/engine.py", "anonymizer response has invalid chunks"),
        ("app/rag/engine.py", "anonymizer response has no session id"),
        ("app/rag/engine.py", "anonymizer response has invalid chunk item"),
        ("app/rag/engine.py", "anonymizer chunk has no anonymized_text"),
        ("app/rag/engine.py", "internal route used; no anonymized prompt generated"),
        ("app/rag/engine.py", "external route uses anonymized prompt variables"),
        ("app/rag/engine.py", "fallback to internal because anonymizer failed:"),
        # engine.py — internal pre-init programmer guard (bug-only path).
        ("app/rag/engine.py", "HybridRAG Engine not initialized yet."),
        # engine.py — LLM context-envelope structural protocol tokens
        # (machine-parsed delimiters, not prose; changing breaks parsing).
        ("app/rag/engine.py", "<doc id='"),
        ("app/rag/engine.py", "' page='"),
        ("app/rag/engine.py", "SOURCE_START id="),
        # generator.py — provider/operation diagnostic + retry/failure
        # log-context labels (operator-facing telemetry, not user/LLM text).
        ("app/rag/generator.py", "OpenRouter generation"),
        ("app/rag/generator.py", "failed with status"),
        ("app/rag/generator.py", "OpenRouter generation retry"),
        ("app/rag/generator.py", "OpenAI-compatible chat generation"),
        ("app/rag/generator.py", "OpenRouter streaming generation"),
        ("app/rag/generator.py", "OpenAI-compatible chat generation retry"),
        ("app/rag/generator.py", "OpenAI-compatible completion generation"),
        ("app/rag/generator.py", "OpenRouter streaming generation failed"),
        ("app/rag/generator.py", "Llama server"),
        ("app/rag/generator.py", "OpenAI-compatible chat streaming generation"),
        ("app/rag/generator.py", "OpenAI-compatible completion generation retry"),
        ("app/rag/generator.py", "OpenAI-compatible completion streaming generation"),
        ("app/rag/generator.py", "Llama server retry"),
        (
            "app/rag/generator.py",
            "OpenAI-compatible completion streaming generation failed",
        ),
        ("app/rag/generator.py", "Llama streaming generation failed"),
        ("app/rag/generator.py", "Ollama streaming generation failed"),
        ("app/rag/generator.py", "OpenAI-compatible chat streaming generation failed"),
    }
)


def _flagged_by_file() -> dict[str, list[tuple[int, str]]]:
    out: dict[str, list[tuple[int, str]]] = {}
    for rel in TARGET_FILES:
        src = (REPO_BACKEND / rel).read_text(encoding="utf-8")
        out[rel] = find_hardcoded_user_text(src)
    return out


def test_no_unallowlisted_hardcoded_user_text() -> None:
    offenders: list[str] = []
    for rel, items in _flagged_by_file().items():
        for lineno, value in items:
            if (rel, _normalize(value)) not in ALLOWLIST:
                offenders.append(f"{rel}:{lineno}: {value[:120]!r}")
    assert not offenders, (
        "Hard-coded user/LLM-facing text detected in scoped files. Either "
        "externalize it into backend/app/rag/internalprompting/{it,en} via the "
        "existing message loaders, or — if it is genuinely internal/technical — "
        "add it to ALLOWLIST with a justification comment.\n" + "\n".join(offenders)
    )


def test_allowlist_has_no_stale_entries() -> None:
    present: dict[str, set[str]] = {
        rel: {_normalize(v) for _, v in items}
        for rel, items in _flagged_by_file().items()
    }
    stale = sorted(
        (rel, txt)
        for (rel, txt) in ALLOWLIST
        if txt not in present.get(rel, set())
    )
    assert not stale, (
        "Stale ALLOWLIST entries no longer present in source (remove them): "
        f"{stale}"
    )


def test_detector_flags_obvious_user_string() -> None:
    src = (
        "def f():\n"
        '    raise ValueError("Please provide a valid tender document '
        'before continuing.")\n'
    )
    found = find_hardcoded_user_text(src)
    assert any(
        "Please provide a valid tender document" in v for _, v in found
    ), "Detector failed to flag an obvious user-facing literal"


def test_detector_exempts_structural_categories() -> None:
    src = (
        '"""Module docstring with prose words here."""\n'
        "import re\n"
        "import structlog\n"
        "logger = structlog.get_logger()\n"
        "RX = re.compile(r'some pattern with spaces')\n"
        "def g():\n"
        '    """Function docstring sentence."""\n'
        '    logger.info("operator log message here")\n'
        '    url = "https://example.com/v1/chat"\n'
        '    code = "RAG_MODE_QA"\n'
        "    return RX\n"
    )
    found = {v for _, v in find_hardcoded_user_text(src)}
    assert found == set(), f"Structural exemptions leaked: {found}"


def test_allowlisted_internal_strings_stay_exempt_in_real_files() -> None:
    # Sanity: the documented internal guard is detected (so the allowlist
    # entry is load-bearing) but allowlisted, not an offender.
    eng = find_hardcoded_user_text(
        (REPO_BACKEND / "app/rag/engine.py").read_text(encoding="utf-8")
    )
    assert any(
        "HybridRAG Engine not initialized yet." in v for _, v in eng
    ), "Expected the internal init-guard literal to be detected (then allowlisted)"
    assert (
        "app/rag/engine.py",
        "HybridRAG Engine not initialized yet.",
    ) in ALLOWLIST
