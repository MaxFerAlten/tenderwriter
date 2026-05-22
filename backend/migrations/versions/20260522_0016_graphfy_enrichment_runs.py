"""add graphfy enrichment runs

Revision ID: 20260522_0016
Revises: 20260521_0015
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "20260522_0016"
down_revision = "20260521_0015"
branch_labels = None
depends_on = None

STATUS_VALUES = (
    "queued",
    "preparing_corpus",
    "running_graphfy",
    "uploading_minio",
    "importing_neo4j",
    "completed",
    "failed",
    "cancelled",
)


def _has_table(inspector, table_name: str) -> bool:
    return table_name in inspector.get_table_names()


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if _has_table(inspector, "graphfy_enrichment_runs"):
        return

    status_enum = postgresql.ENUM(
        *STATUS_VALUES,
        name="graphfyenrichmentstatus",
        create_type=True,
    )
    status_enum.create(bind, checkfirst=True)
    table_status_enum = postgresql.ENUM(
        *STATUS_VALUES,
        name="graphfyenrichmentstatus",
        create_type=False,
    )

    op.create_table(
        "graphfy_enrichment_runs",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "tender_id",
            sa.Integer(),
            sa.ForeignKey("tenders.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "document_id",
            sa.Integer(),
            sa.ForeignKey("documents.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("status", table_status_enum, nullable=False, server_default="queued"),
        sa.Column("stage", sa.String(length=64), nullable=False, server_default="queued"),
        sa.Column("progress", sa.Float(), nullable=False, server_default="0"),
        sa.Column("minio_bucket", sa.String(length=255), nullable=True),
        sa.Column("minio_object_name", sa.String(length=1000), nullable=True),
        sa.Column("graph_json_sha256", sa.String(length=64), nullable=True),
        sa.Column("relations_imported", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_by",
            sa.Integer(),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "metadata_json",
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=False,
            server_default="{}",
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "progress >= 0 AND progress <= 100",
            name="ck_graphfy_enrichment_runs_progress_range",
        ),
    )
    op.create_index(
        "ix_graphfy_enrichment_runs_tender_id",
        "graphfy_enrichment_runs",
        ["tender_id"],
    )
    op.create_index(
        "ix_graphfy_enrichment_runs_document_id",
        "graphfy_enrichment_runs",
        ["document_id"],
    )
    op.create_index(
        "ix_graphfy_enrichment_runs_status",
        "graphfy_enrichment_runs",
        ["status"],
    )
    op.create_index(
        "ix_graphfy_enrichment_runs_document_created",
        "graphfy_enrichment_runs",
        ["document_id", "created_at"],
    )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if _has_table(inspector, "graphfy_enrichment_runs"):
        op.drop_index(
            "ix_graphfy_enrichment_runs_document_created",
            table_name="graphfy_enrichment_runs",
        )
        op.drop_index(
            "ix_graphfy_enrichment_runs_status",
            table_name="graphfy_enrichment_runs",
        )
        op.drop_index(
            "ix_graphfy_enrichment_runs_document_id",
            table_name="graphfy_enrichment_runs",
        )
        op.drop_index(
            "ix_graphfy_enrichment_runs_tender_id",
            table_name="graphfy_enrichment_runs",
        )
        op.drop_table("graphfy_enrichment_runs")

    status_enum = postgresql.ENUM(name="graphfyenrichmentstatus")
    status_enum.drop(bind, checkfirst=True)
