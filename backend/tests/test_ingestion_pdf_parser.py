"""Tests for adaptive PDF parsing during ingestion."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import patch

import pytest

from app.ingestion.pdf_parser import (
    PdfPageProfile,
    PdfParseResult,
    _partition_pdf_elements,
    _table_score,
    classify_pdf_pages,
    parse_pdf_adaptively,
)
from app.ingestion.pipeline import DocumentParsingError, IngestionPipeline


class _FakeElement:
    def __init__(self, text: str, page_number: int, category: str) -> None:
        self.text = text
        self.metadata = SimpleNamespace(
            page_number=page_number,
            section=None,
            filename="tender.pdf",
            text_as_html=None,
        )
        self.category = category

    def __str__(self) -> str:
        return self.text


def _element(text: str, page_number: int, category: str = "Text"):
    return _FakeElement(text, page_number, category)


class _FakePage:
    def __init__(
        self,
        *,
        drawings: list[dict] | None = None,
        tables: list[object] | None = None,
    ) -> None:
        self._drawings = drawings or []
        self._tables = tables or []

    def get_drawings(self) -> list[dict]:
        return self._drawings

    def find_tables(self):
        return SimpleNamespace(tables=self._tables)


def test_classify_pdf_pages_keeps_native_text_out_of_ocr() -> None:
    profiles = [
        PdfPageProfile(page_number=1, text_chars=1200, table_score=0.0),
        PdfPageProfile(page_number=2, text_chars=5, table_score=0.0),
        PdfPageProfile(page_number=3, text_chars=900, table_score=0.9),
    ]

    classification = classify_pdf_pages(
        profiles,
        native_text_min_chars=80,
        table_score_threshold=0.7,
    )

    assert classification.native_pages == (1,)
    assert classification.ocr_pages == (2,)
    assert classification.table_pages == (3,)


def test_table_score_uses_find_tables_as_strong_signal() -> None:
    page = _FakePage(tables=[object()])

    assert _table_score(page, "ordinary native text", table_detection_enabled=True) >= 0.7


def test_table_score_ignores_one_delimiter_and_one_drawing_line() -> None:
    page = _FakePage(
        drawings=[{"items": [("l", (0, 0), (100, 0))]}],
    )

    assert _table_score(page, "label | value", table_detection_enabled=True) == 0.0


def test_table_detection_can_be_disabled() -> None:
    page = _FakePage(tables=[object()])

    assert _table_score(page, "A | B\n1 | 2\n3 | 4", table_detection_enabled=False) == 0.0


def test_parse_pdf_adaptively_uses_fast_for_native_pdf() -> None:
    profiles = [
        PdfPageProfile(page_number=1, text_chars=1200, table_score=0.0),
        PdfPageProfile(page_number=2, text_chars=800, table_score=0.0),
    ]

    with (
        patch("app.ingestion.pdf_parser.preflight_pdf", return_value=profiles),
        patch(
            "app.ingestion.pdf_parser._partition_pdf_elements",
            return_value=[_element("native", 1)],
        ) as partition,
    ):
        result = parse_pdf_adaptively("tender.pdf")

    partition.assert_called_once_with(
        "tender.pdf",
        strategy="fast",
        infer_table_structure=False,
    )
    assert result.stats["ocr_pages"] == 0
    assert result.stats["table_pages"] == 0


def test_preflight_failure_uses_explicit_fast_parser_only() -> None:
    with (
        patch(
            "app.ingestion.pdf_parser.preflight_pdf",
            side_effect=RuntimeError("preflight failed"),
        ),
        patch(
            "app.ingestion.pdf_parser._partition_pdf_elements",
            return_value=[_element("native", 1)],
        ) as partition,
    ):
        result = parse_pdf_adaptively("tender.pdf")

    partition.assert_called_once_with(
        "tender.pdf",
        strategy="fast",
        infer_table_structure=False,
    )
    assert result.warnings == [
        {"code": "pdf_preflight_fallback", "detail": "preflight failed"}
    ]
    assert result.stats["pdf_strategy"] == "fast_preflight_fallback"


def test_parse_pdf_adaptively_limits_hi_res_to_selected_pages() -> None:
    profiles = [
        PdfPageProfile(page_number=1, text_chars=1200, table_score=0.0),
        PdfPageProfile(page_number=2, text_chars=0, table_score=0.0),
        PdfPageProfile(page_number=3, text_chars=900, table_score=0.9),
    ]
    calls: list[tuple[str, bool, tuple[int, ...] | None]] = []

    def fake_partition(
        file_path: str,
        *,
        strategy: str,
        infer_table_structure: bool,
        source_pages: tuple[int, ...] | None = None,
    ):
        del file_path
        calls.append((strategy, infer_table_structure, source_pages))
        if strategy == "fast":
            return [_element("native", 1)]
        return [_element("enriched", 1)]

    with (
        patch("app.ingestion.pdf_parser.preflight_pdf", return_value=profiles),
        patch(
            "app.ingestion.pdf_parser._partition_pdf_elements",
            side_effect=fake_partition,
        ),
    ):
        result = parse_pdf_adaptively("tender.pdf", hi_res_group_size=4)

    assert calls == [
        ("fast", False, None),
        ("hi_res", False, (2,)),
        ("hi_res", True, (3,)),
    ]
    assert result.stats["native_pages"] == 1
    assert result.stats["ocr_pages"] == 1
    assert result.stats["table_pages"] == 1


def test_temporary_pdf_page_number_maps_back_to_source_page(tmp_path) -> None:
    import fitz

    source_path = tmp_path / "source.pdf"
    with fitz.open() as document:
        document.new_page()
        document.new_page()
        document.save(source_path)

    with patch(
        "unstructured.partition.pdf.partition_pdf",
        return_value=[_element("selected page", 1)],
    ):
        elements = _partition_pdf_elements(
            str(source_path),
            strategy="hi_res",
            infer_table_structure=False,
            source_pages=(2,),
        )

    assert elements[0].metadata.page_number == 2


def test_selective_enrichment_failure_keeps_fast_page_elements() -> None:
    profiles = [
        PdfPageProfile(page_number=1, text_chars=1200, table_score=0.0),
        PdfPageProfile(page_number=2, text_chars=0, table_score=0.0),
    ]

    def fake_partition(
        file_path: str,
        *,
        strategy: str,
        infer_table_structure: bool,
        source_pages: tuple[int, ...] | None = None,
    ):
        del file_path, infer_table_structure, source_pages
        if strategy == "fast":
            return [_element("native", 1), _element("fast fallback", 2)]
        raise RuntimeError("OCR unavailable")

    with (
        patch("app.ingestion.pdf_parser.preflight_pdf", return_value=profiles),
        patch(
            "app.ingestion.pdf_parser._partition_pdf_elements",
            side_effect=fake_partition,
        ),
    ):
        result = parse_pdf_adaptively("tender.pdf")

    assert [element["text"] for element in result.elements] == [
        "native",
        "fast fallback",
    ]
    assert result.warnings == [
        {
            "code": "pdf_ocr_fallback",
            "pages": [2],
            "detail": "OCR unavailable",
        }
    ]


def test_pipeline_uses_adaptive_parser_and_keeps_diagnostics() -> None:
    parsed = [{"type": "Text", "text": "native", "metadata": {"page_number": 1}}]
    result = PdfParseResult(
        elements=parsed,
        warnings=[{"code": "pdf_ocr_fallback", "pages": [2]}],
        stats={"pdf_pages": 2, "native_pages": 1, "ocr_pages": 1, "table_pages": 0},
    )
    pipeline = IngestionPipeline(SimpleNamespace())

    with patch("app.ingestion.pdf_parser.parse_pdf_adaptively", return_value=result):
        elements = pipeline._parse_document("tender.pdf")

    assert elements == parsed
    assert pipeline.parse_warnings == result.warnings
    assert pipeline.parse_stats == result.stats


def test_pipeline_passes_table_detection_setting_to_adaptive_parser() -> None:
    result = PdfParseResult(elements=[], warnings=[], stats={})
    pipeline = IngestionPipeline(SimpleNamespace())

    with patch(
        "app.ingestion.pdf_parser.parse_pdf_adaptively",
        return_value=result,
    ) as adaptive_parser:
        pipeline._parse_document("tender.pdf")

    assert (
        adaptive_parser.call_args.kwargs["table_detection_enabled"]
        is not None
    )


def test_pipeline_raises_when_adaptive_fast_parse_fails() -> None:
    pipeline = IngestionPipeline(SimpleNamespace())

    with (
        patch(
            "app.ingestion.pdf_parser.parse_pdf_adaptively",
            side_effect=RuntimeError("fast parser failed"),
        ),
        patch("unstructured.partition.auto.partition") as auto_partition,
        pytest.raises(DocumentParsingError, match="fast parser failed"),
    ):
        pipeline._parse_document("tender.pdf")

    auto_partition.assert_not_called()
