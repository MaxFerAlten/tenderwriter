"""add rag inference accumulator trace tables

Revision ID: 20260521_0015
Revises: 20260517_0014
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20260521_0015"
down_revision = "20260517_0014"
branch_labels = None
depends_on = None


def _has_table(inspector, table_name: str) -> bool:
    return table_name in inspector.get_table_names()


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    if not _has_table(inspector, "rag_search_session"):
        op.create_table(
            "rag_search_session",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("tender_id", sa.Integer(), sa.ForeignKey("tenders.id", ondelete="SET NULL"), nullable=True),
            sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
            sa.Column("query", sa.Text(), nullable=False),
            sa.Column("normalized_query", sa.Text(), nullable=True),
            sa.Column("language", sa.String(length=8), nullable=False, server_default="it"),
            sa.Column("intent", sa.String(length=64), nullable=True),
            sa.Column("coverage_score", sa.Float(), nullable=False, server_default="0"),
            sa.Column("status", sa.String(length=32), nullable=False, server_default="running"),
            sa.Column("metadata_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default="{}"),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
            sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        )
        op.create_index("ix_rag_search_session_tender_id", "rag_search_session", ["tender_id"])
        op.create_index("ix_rag_search_session_user_id", "rag_search_session", ["user_id"])

    if not _has_table(inspector, "rag_search_facet_state"):
        op.create_table(
            "rag_search_facet_state",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("session_id", sa.Integer(), sa.ForeignKey("rag_search_session.id", ondelete="CASCADE"), nullable=False),
            sa.Column("facet_key", sa.String(length=80), nullable=False),
            sa.Column("facet_label", sa.String(length=200), nullable=False),
            sa.Column("required", sa.Boolean(), nullable=False, server_default=sa.text("true")),
            sa.Column("status", sa.String(length=32), nullable=False),
            sa.Column("confidence", sa.Float(), nullable=False, server_default="0"),
            sa.Column("evidence_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("fact_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("relation_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("missing_reason", sa.Text(), nullable=True),
            sa.Column("metadata_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default="{}"),
        )
        op.create_index("ix_rag_search_facet_state_session_id", "rag_search_facet_state", ["session_id"])
        op.create_index("ix_rag_search_facet_state_facet_key", "rag_search_facet_state", ["facet_key"])

    if not _has_table(inspector, "rag_search_evidence"):
        op.create_table(
            "rag_search_evidence",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("session_id", sa.Integer(), sa.ForeignKey("rag_search_session.id", ondelete="CASCADE"), nullable=False),
            sa.Column("facet_key", sa.String(length=80), nullable=False),
            sa.Column("evidence_uid", sa.String(length=128), nullable=False),
            sa.Column("source", sa.String(length=32), nullable=False),
            sa.Column("text", sa.Text(), nullable=False),
            sa.Column("text_hash", sa.String(length=64), nullable=False),
            sa.Column("score", sa.Float(), nullable=False),
            sa.Column("document_id", sa.Integer(), nullable=True),
            sa.Column("chunk_index", sa.Integer(), nullable=True),
            sa.Column("page_number", sa.Integer(), nullable=True),
            sa.Column("source_document_ref", sa.Text(), nullable=True),
            sa.Column("section_title", sa.Text(), nullable=True),
            sa.Column("ontology_domain", sa.String(length=80), nullable=True),
            sa.Column("metadata_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default="{}"),
        )
        op.create_index("ix_rag_search_evidence_session_id", "rag_search_evidence", ["session_id"])
        op.create_index("ix_rag_search_evidence_facet_key", "rag_search_evidence", ["facet_key"])
        op.create_index("ix_rag_search_evidence_evidence_uid", "rag_search_evidence", ["evidence_uid"])
        op.create_index("ix_rag_search_evidence_text_hash", "rag_search_evidence", ["text_hash"])

    if not _has_table(inspector, "rag_search_fact"):
        op.create_table(
            "rag_search_fact",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("session_id", sa.Integer(), sa.ForeignKey("rag_search_session.id", ondelete="CASCADE"), nullable=False),
            sa.Column("facet_key", sa.String(length=80), nullable=False),
            sa.Column("fact_key", sa.String(length=128), nullable=False),
            sa.Column("value", sa.Text(), nullable=False),
            sa.Column("normalized_value", sa.Text(), nullable=True),
            sa.Column("confidence", sa.Float(), nullable=False),
            sa.Column("is_numeric_or_identifier", sa.Boolean(), nullable=False, server_default=sa.text("false")),
            sa.Column("evidence_uids", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default="[]"),
            sa.Column("metadata_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default="{}"),
        )
        op.create_index("ix_rag_search_fact_session_id", "rag_search_fact", ["session_id"])
        op.create_index("ix_rag_search_fact_facet_key", "rag_search_fact", ["facet_key"])
        op.create_index("ix_rag_search_fact_fact_key", "rag_search_fact", ["fact_key"])

    if not _has_table(inspector, "rag_search_relation"):
        op.create_table(
            "rag_search_relation",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("session_id", sa.Integer(), sa.ForeignKey("rag_search_session.id", ondelete="CASCADE"), nullable=False),
            sa.Column("facet_key", sa.String(length=80), nullable=False),
            sa.Column("relation_uid", sa.String(length=128), nullable=False),
            sa.Column("source_node", sa.Text(), nullable=False),
            sa.Column("target_node", sa.Text(), nullable=False),
            sa.Column("relation_type", sa.String(length=80), nullable=False),
            sa.Column("confidence", sa.Float(), nullable=False),
            sa.Column("path", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default="[]"),
            sa.Column("evidence_uids", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default="[]"),
            sa.Column("metadata_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default="{}"),
        )
        op.create_index("ix_rag_search_relation_session_id", "rag_search_relation", ["session_id"])
        op.create_index("ix_rag_search_relation_facet_key", "rag_search_relation", ["facet_key"])
        op.create_index("ix_rag_search_relation_relation_uid", "rag_search_relation", ["relation_uid"])

    if not _has_table(inspector, "rag_search_inference_step"):
        op.create_table(
            "rag_search_inference_step",
            sa.Column("id", sa.Integer(), primary_key=True),
            sa.Column("session_id", sa.Integer(), sa.ForeignKey("rag_search_session.id", ondelete="CASCADE"), nullable=False),
            sa.Column("step_index", sa.Integer(), nullable=False),
            sa.Column("action", sa.String(length=80), nullable=False),
            sa.Column("facet_key", sa.String(length=80), nullable=True),
            sa.Column("query", sa.Text(), nullable=True),
            sa.Column("retriever", sa.String(length=32), nullable=True),
            sa.Column("metadata_json", postgresql.JSONB(astext_type=sa.Text()), nullable=False, server_default="{}"),
            sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        )
        op.create_index("ix_rag_search_inference_step_session_id", "rag_search_inference_step", ["session_id"])


def downgrade() -> None:
    for table_name in (
        "rag_search_inference_step",
        "rag_search_relation",
        "rag_search_fact",
        "rag_search_evidence",
        "rag_search_facet_state",
        "rag_search_session",
    ):
        op.drop_table(table_name)
