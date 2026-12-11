"""persist lexical-only RAG chunks

Revision ID: 20261204_0015
Revises: 20260517_0014
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20261204_0015"
down_revision = "20260517_0014"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "rag_lexical_chunks",
        sa.Column("id", sa.Integer(), primary_key=True, nullable=False),
        sa.Column(
            "collection_name",
            sa.String(length=100),
            nullable=False,
            server_default="documents",
        ),
        sa.Column("document_key", sa.String(length=512), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("chunk_index", sa.Integer(), nullable=False),
        sa.Column(
            "metadata_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default=sa.text("'{}'::jsonb"),
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=True,
            server_default=sa.text("now()"),
        ),
        sa.UniqueConstraint(
            "collection_name",
            "document_key",
            "chunk_index",
            name="uq_rag_lexical_chunks_document_chunk",
        ),
    )
    op.create_index(
        "ix_rag_lexical_chunks_collection_name",
        "rag_lexical_chunks",
        ["collection_name"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_rag_lexical_chunks_collection_name", table_name="rag_lexical_chunks")
    op.drop_table("rag_lexical_chunks")
