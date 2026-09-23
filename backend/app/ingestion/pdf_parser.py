"""Adaptive PDF parsing with selective OCR and table recognition."""

from __future__ import annotations

import os
import re
import tempfile
import time
from contextlib import suppress
from dataclasses import dataclass
from typing import Any

import structlog

logger = structlog.get_logger()

_TABLE_ROW_RE = re.compile(r"(?:\S+\s{2,}){2,}\S+")


@dataclass(frozen=True, slots=True)
class PdfPageProfile:
    """Cheap signals used to select the parser for one PDF page."""

    page_number: int
    text_chars: int
    table_score: float
    image_count: int = 0


@dataclass(frozen=True, slots=True)
class PdfPageClassification:
    """Pages grouped by the work they require."""

    native_pages: tuple[int, ...]
    ocr_pages: tuple[int, ...]
    table_pages: tuple[int, ...]


@dataclass(slots=True)
class PdfParseResult:
    """Parsed elements plus diagnostics exposed by the ingestion pipeline."""

    elements: list[dict[str, Any]]
    warnings: list[dict[str, object]]
    stats: dict[str, object]


def _line_orientation(item: object) -> str | None:
    if not isinstance(item, (tuple, list)) or len(item) < 3 or item[0] != "l":
        return None
    start, end = item[1], item[2]
    try:
        start_x, start_y = float(start.x), float(start.y)
        end_x, end_y = float(end.x), float(end.y)
    except AttributeError:
        try:
            start_x, start_y = map(float, start)
            end_x, end_y = map(float, end)
        except (TypeError, ValueError):
            return None
    if abs(start_y - end_y) <= 1 and abs(start_x - end_x) >= 20:
        return "horizontal"
    if abs(start_x - end_x) <= 1 and abs(start_y - end_y) >= 20:
        return "vertical"
    return None


def _table_score(
    page,
    text: str,
    *,
    table_detection_enabled: bool = True,
) -> float:
    if not table_detection_enabled:
        return 0.0

    try:
        detected_tables = getattr(page.find_tables(), "tables", ())
        if detected_tables:
            return 1.0
    except Exception:
        pass

    lines = [line.strip() for line in text.splitlines() if line.strip()]
    aligned_rows = sum(bool(_TABLE_ROW_RE.search(line)) for line in lines)
    pipe_rows = sum(line.count("|") >= 2 for line in lines)
    text_score = 0.8 if max(aligned_rows, pipe_rows) >= 3 else 0.0

    try:
        orientations = [
            _line_orientation(item)
            for drawing in page.get_drawings()
            for item in drawing.get("items") or []
        ]
    except Exception:
        orientations = []
    horizontal_lines = orientations.count("horizontal")
    vertical_lines = orientations.count("vertical")
    drawing_score = 0.75 if horizontal_lines >= 3 and vertical_lines >= 2 else 0.0
    return max(text_score, drawing_score)


def preflight_pdf(
    file_path: str,
    *,
    table_detection_enabled: bool = True,
) -> list[PdfPageProfile]:
    """Inspect text, images, and layout signals without rendering or OCR."""

    import fitz

    profiles: list[PdfPageProfile] = []
    with fitz.open(file_path) as document:
        for page_index, page in enumerate(document):
            text = page.get_text("text") or ""
            text_chars = len(re.sub(r"\s+", "", text))
            try:
                image_count = len(page.get_images(full=True))
            except Exception:
                image_count = 0
            profiles.append(
                PdfPageProfile(
                    page_number=page_index + 1,
                    text_chars=text_chars,
                    table_score=_table_score(
                        page,
                        text,
                        table_detection_enabled=table_detection_enabled,
                    ),
                    image_count=image_count,
                )
            )
    return profiles


def classify_pdf_pages(
    profiles: list[PdfPageProfile],
    *,
    native_text_min_chars: int = 80,
    table_score_threshold: float = 0.7,
) -> PdfPageClassification:
    """Classify pages while keeping native text out of expensive OCR."""

    ocr_pages = tuple(
        profile.page_number
        for profile in profiles
        if profile.text_chars < native_text_min_chars
    )
    table_pages = tuple(
        profile.page_number
        for profile in profiles
        if profile.table_score >= table_score_threshold
    )
    selected = set(ocr_pages) | set(table_pages)
    native_pages = tuple(
        profile.page_number for profile in profiles if profile.page_number not in selected
    )
    return PdfPageClassification(
        native_pages=native_pages,
        ocr_pages=ocr_pages,
        table_pages=table_pages,
    )


def _page_groups(pages: tuple[int, ...], group_size: int) -> list[tuple[int, ...]]:
    size = max(1, group_size)
    return [pages[index : index + size] for index in range(0, len(pages), size)]


def _partition_pdf_elements(
    file_path: str,
    *,
    strategy: str,
    infer_table_structure: bool,
    source_pages: tuple[int, ...] | None = None,
):
    """Partition a PDF, optionally through a temporary page subset."""

    from unstructured.partition.pdf import partition_pdf

    if not source_pages:
        return partition_pdf(
            filename=file_path,
            strategy=strategy,
            infer_table_structure=infer_table_structure,
        )

    import fitz

    temporary_path = ""
    try:
        with fitz.open(file_path) as source:
            subset = fitz.open()
            for page_number in source_pages:
                subset.insert_pdf(source, from_page=page_number - 1, to_page=page_number - 1)
            with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as temporary:
                temporary_path = temporary.name
            subset.save(temporary_path)
            subset.close()

        elements = partition_pdf(
            filename=temporary_path,
            strategy=strategy,
            infer_table_structure=infer_table_structure,
        )
        for element in elements:
            metadata = getattr(element, "metadata", None)
            subset_page = getattr(metadata, "page_number", None)
            if metadata is not None and isinstance(subset_page, int):
                metadata.page_number = source_pages[subset_page - 1]
        return elements
    finally:
        if temporary_path:
            with suppress(FileNotFoundError):
                os.unlink(temporary_path)


def _convert_elements(elements) -> list[dict[str, Any]]:
    parsed: list[dict[str, Any]] = []
    for element in elements:
        element_type = type(element).__name__
        element_metadata = getattr(element, "metadata", None)
        is_table = (
            element_type.casefold() == "table"
            or getattr(element, "category", None) == "Table"
        )
        metadata: dict[str, Any] = {
            "page_number": getattr(element_metadata, "page_number", None),
            "section": getattr(element_metadata, "section", None),
            "filename": getattr(element_metadata, "filename", None),
        }
        if is_table:
            metadata["is_table"] = True
            text_as_html = getattr(element_metadata, "text_as_html", None)
            if text_as_html:
                metadata["text_as_html"] = text_as_html
        parsed.append(
            {
                "type": element_type,
                "text": str(element),
                "metadata": metadata,
            }
        )
    return parsed


def parse_pdf_adaptively(
    file_path: str,
    *,
    native_text_min_chars: int = 80,
    table_score_threshold: float = 0.7,
    hi_res_group_size: int = 8,
    table_detection_enabled: bool = True,
) -> PdfParseResult:
    """Parse all pages fast, then enrich only pages needing OCR or tables."""

    warnings: list[dict[str, object]] = []
    preflight_failed = False
    try:
        profiles = preflight_pdf(
            file_path,
            table_detection_enabled=table_detection_enabled,
        )
    except Exception as exc:
        logger.warning("PDF preflight failed; using explicit fast parser", error=str(exc))
        profiles = []
        preflight_failed = True
        warnings.append(
            {
                "code": "pdf_preflight_fallback",
                "detail": str(exc),
            }
        )

    classification = classify_pdf_pages(
        profiles,
        native_text_min_chars=native_text_min_chars,
        table_score_threshold=table_score_threshold,
    )
    fast_started = time.perf_counter()
    fast_elements = _convert_elements(
        _partition_pdf_elements(
            file_path,
            strategy="fast",
            infer_table_structure=False,
        )
    )
    fast_parse_seconds = time.perf_counter() - fast_started

    if preflight_failed:
        fast_page_numbers = {
            (element.get("metadata") or {}).get("page_number")
            for element in fast_elements
        }
        fast_page_numbers.discard(None)
        return PdfParseResult(
            elements=fast_elements,
            warnings=warnings,
            stats={
                "pdf_pages": len(fast_page_numbers),
                "native_pages": len(fast_page_numbers),
                "ocr_pages": 0,
                "table_pages": 0,
                "fast_parse_seconds": round(fast_parse_seconds, 3),
                "selective_hi_res_seconds": 0.0,
                "selected_page_groups": [],
                "pdf_strategy": "fast_preflight_fallback",
            },
        )

    enriched_by_page: dict[int, list[dict[str, Any]]] = {}
    selected_page_groups: list[dict[str, object]] = []
    ocr_only_pages = tuple(
        page for page in classification.ocr_pages if page not in classification.table_pages
    )
    work = (
        (ocr_only_pages, False, "ocr"),
        (classification.table_pages, True, "table"),
    )
    selective_started = time.perf_counter()
    for pages, infer_tables, parser_kind in work:
        for page_group in _page_groups(pages, hi_res_group_size):
            selected_page_groups.append(
                {
                    "kind": parser_kind,
                    "pages": list(page_group),
                }
            )
            try:
                enriched = _convert_elements(
                    _partition_pdf_elements(
                        file_path,
                        strategy="hi_res",
                        infer_table_structure=infer_tables,
                        source_pages=page_group,
                    )
                )
            except Exception as exc:
                logger.warning(
                    "Selective PDF enrichment failed",
                    pages=page_group,
                    parser_kind=parser_kind,
                    error=str(exc),
                )
                warnings.append(
                    {
                        "code": f"pdf_{parser_kind}_fallback",
                        "pages": list(page_group),
                        "detail": str(exc),
                    }
                )
                continue
            for element in enriched:
                page_number = (element.get("metadata") or {}).get("page_number")
                if isinstance(page_number, int):
                    enriched_by_page.setdefault(page_number, []).append(element)
    selective_hi_res_seconds = time.perf_counter() - selective_started

    selected_pages = set(enriched_by_page)
    merged = [
        element
        for element in fast_elements
        if (element.get("metadata") or {}).get("page_number") not in selected_pages
    ]
    for page_number in sorted(enriched_by_page):
        merged.extend(enriched_by_page[page_number])
    merged.sort(
        key=lambda element: (
            (element.get("metadata") or {}).get("page_number") or 0,
        )
    )

    return PdfParseResult(
        elements=merged,
        warnings=warnings,
        stats={
            "pdf_pages": len(profiles),
            "native_pages": len(classification.native_pages),
            "ocr_pages": len(classification.ocr_pages),
            "table_pages": len(classification.table_pages),
            "fast_parse_seconds": round(fast_parse_seconds, 3),
            "selective_hi_res_seconds": round(selective_hi_res_seconds, 3),
            "selected_page_groups": selected_page_groups,
            "pdf_strategy": "adaptive_fast_selective_hi_res",
        },
    )
