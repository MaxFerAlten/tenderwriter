"""merge heads 20260522_0016 and 20261204_0015

Revision ID: 20261211_0017
Revises: 20260522_0016, 20261204_0015

Unisce i due rami paralleli (graphfy_enrichment_runs e rag_lexical_chunks)
che producevano multiple heads e bloccavano ``alembic upgrade head`` all'avvio.
"""

from __future__ import annotations

revision = "20261211_0017"
down_revision = ("20260522_0016", "20261204_0015")
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Merge point: no schema changes, just joins the two heads.
    pass


def downgrade() -> None:
    # Alembic cannot downgrade through a merge automatically.
    pass