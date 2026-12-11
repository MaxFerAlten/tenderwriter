from __future__ import annotations

import re
from pathlib import PurePath, PureWindowsPath

_NUMBERED_SECTION_RE = re.compile(r"^\d+(?:\.\d+)*\.?\s*[A-Za-zÀ-ÖØ-öø-ÿ]")
_ARTICLE_LEADERS = {
    "a", "al", "alla", "con", "dal", "dalla", "di", "della", "del", "e",
    "gli", "i", "il", "in", "l", "la", "le", "lo", "nel", "nella", "per",
    "su", "tra", "un", "una", "uno",
}
_METADATA_FIELDS = {
    "document_id",
    "document_key",
    "doc_type",
    "filename",
    "page_number",
    "chunk_index",
    "retrieval_mode",
    "section_title",
    "source",
    "tender_id",
    "overview_section_start",
}


def _clean_candidate(value: object) -> str:
    if not isinstance(value, str):
        return ""
    text = re.sub(r"\s+", " ", value).strip()
    text = re.sub(r"^#{1,6}\s*", "", text)
    text = re.sub(
        r"^(\d+(?:\.\d+)*\.?)(?=[A-Za-zÀ-ÖØ-öø-ÿ])",
        r"\1 ",
        text,
    )
    return text.strip(" \t\r\n#'\"`“”‘’")


def _is_section_heading(text: str) -> bool:
    if not text or len(text) > 100 or len(text.split()) > 10:
        return False
    if text[-1:] in {".", ",", ";", ":", "!", "?"}:
        return False
    if _NUMBERED_SECTION_RE.match(text):
        return True
    words = re.findall(r"[A-Za-zÀ-ÖØ-öø-ÿ]+", text)
    if not words:
        return False
    first = words[0].casefold()
    if first in _ARTICLE_LEADERS:
        return False
    return text.isupper() or text[0].isupper()


def normalize_section_title(value: object, text: str = "") -> str | None:
    """Keep plausible headings; reject sentence fragments and infer clear headings."""
    candidate = _clean_candidate(value)
    if _is_section_heading(candidate):
        return candidate

    for raw_line in (text or "").splitlines()[:10]:
        line = _clean_candidate(raw_line)
        if _is_section_heading(line) and (
            _NUMBERED_SECTION_RE.match(line) or line.isupper()
        ):
            return line
    return None


def safe_search_metadata(metadata: object, text: str = "") -> dict:
    """Return small display-safe metadata without temp paths or nested debug blobs."""
    if not isinstance(metadata, dict):
        return {}

    safe: dict = {}
    for key in _METADATA_FIELDS:
        value = metadata.get(key)
        if not isinstance(value, (str, int, float, bool)) or value == "":
            continue
        if key == "section_title":
            title = normalize_section_title(value, text)
            if title:
                safe[key] = title
            continue
        if key == "filename":
            filename = str(value).strip()
            if (
                not filename
                or PurePath(filename).name != filename
                or PureWindowsPath(filename).name != filename
            ):
                continue
            safe[key] = filename
            continue
        safe[key] = value

    if "section_title" not in safe:
        title = normalize_section_title(None, text)
        if title:
            safe["section_title"] = title
    return safe
