"""Regression tests for the ingestion bugs documented in bug/000.md."""

from __future__ import annotations

import ast
import os
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]

_TEST_ENV = {
    "APP_SECRET_KEY": "alpha-key-123456789012345678901234567890",
    "ADMIN_PASSWORD": "test-admin-password-1234567890",
    "DATABASE_URL": "postgresql+asyncpg://tester:securepass@localhost:5432/tenderwriter",
    "NEO4J_PASSWORD": "test-neo4j-password-1234567890",
    "MINIO_SECRET_KEY": "test-minio-password-1234567890",
    "ONLYOFFICE_JWT_SECRET": "office-jwt-token-12345678901234567890",
}
for key, value in _TEST_ENV.items():
    os.environ.setdefault(key, value)


def _function_source(path: Path, func_name: str) -> str:
    tree = ast.parse(path.read_text())
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name == func_name:
            return ast.get_source_segment(path.read_text(), node)
    raise AssertionError(f"{func_name} not found in {path}")


class TestEnqueueAfterCommit:
    def test_upload_endpoint_commits_before_enqueuing_celery_task(self):
        source = _function_source(
            BACKEND_DIR / "app" / "api" / "tenders.py", "import_tender_document"
        )
        delay_pos = source.index("index_document_task.delay")
        commit_pos = source.index("await db.commit()")
        assert commit_pos < delay_pos, (
            "Document must be committed before enqueuing the Celery task, "
            "otherwise the worker can run before the row is visible."
        )

    def test_worker_retries_when_document_row_missing(self):
        source = _function_source(BACKEND_DIR / "app" / "tasks.py", "index_document_task")
        assert '"not_found"' in source, (
            "index_document_task must surface a missing Document row as a "
            "retryable outcome instead of returning success."
        )
        not_found_pos = source.index('outcome == "not_found"')
        assert "self.retry" in source[not_found_pos:], (
            "the not_found branch must trigger self.retry"
        )


class TestMinioKeyUniqueness:
    def test_same_filename_same_tender_yields_distinct_object_keys(self):
        from app.utils.naming import get_tender_upload_path

        key_a = get_tender_upload_path(
            user_prefix="mario", tender_title="Gara", tender_id=7,
            filename="bando.pdf", document_id=101,
        )
        key_b = get_tender_upload_path(
            user_prefix="mario", tender_title="Gara", tender_id=7,
            filename="bando.pdf", document_id=102,
        )
        assert key_a != key_b
        assert "bando.pdf" in key_a and "bando.pdf" in key_b
        assert "/uploaded/101/bando.pdf" in key_a
        assert "/uploaded/102/bando.pdf" in key_b
