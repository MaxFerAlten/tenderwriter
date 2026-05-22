import os

import pytest

# ---------------------------------------------------------------------------
# Minimal env vars so Settings() can be constructed in unit tests that don't
# need a live database.  Tests that actually talk to Postgres/Neo4j/Minio run
# inside Docker where the real values are injected via the compose .env file.
# ---------------------------------------------------------------------------
_TEST_ENV_DEFAULTS = {
    "APP_SECRET_KEY": "alpha-key-123456789012345678901234567890",
    "ADMIN_PASSWORD": "test-admin-password-1234567890",
    "DATABASE_URL": "postgresql+asyncpg://tester:securepass@localhost:5432/tenderwriter",
    "NEO4J_PASSWORD": "test-neo4j-password-1234567890",
    "MINIO_SECRET_KEY": "test-minio-password-1234567890",
    "ONLYOFFICE_JWT_SECRET": "office-jwt-token-12345678901234567890",
}
for _key, _value in _TEST_ENV_DEFAULTS.items():
    os.environ.setdefault(_key, _value)

from app.rag.procedure_profiles import OSCAT_SCT_TOSCANA_PROFILE


@pytest.fixture
def oscat_profile():
    return (OSCAT_SCT_TOSCANA_PROFILE,)


@pytest.fixture
def oscat_profile_ids():
    return ("oscat_sct_toscana",)
