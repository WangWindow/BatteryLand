"""Store content-addressed battery analyses and rebuildable cycle caches."""

import sqlalchemy as sa
from alembic import op

revision = "0014_battery_analysis_cache"
down_revision = "0013_split_dataset_link"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "battery_analyses",
        sa.Column("content_sha256", sa.String(64), primary_key=True),
        sa.Column("schema_version", sa.Integer(), server_default="1", nullable=False),
        sa.Column("status", sa.String(), server_default="ready", nullable=False),
        sa.Column("error", sa.String(), nullable=True),
        sa.Column("metadata", sa.JSON(), server_default="{}", nullable=False),
        sa.Column("cycles", sa.JSON(), server_default="{}", nullable=False),
        sa.Column("trajectory", sa.JSON(), server_default="{}", nullable=False),
        sa.Column("details", sa.JSON(), server_default="{}", nullable=False),
        sa.Column("first_discharge_ah", sa.Float(), nullable=True),
        sa.Column("nominal_window_ah", sa.Float(), nullable=True),
        sa.Column("cycle_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("cycle_min", sa.Integer(), nullable=True),
        sa.Column("cycle_max", sa.Integer(), nullable=True),
        sa.Column(
            "created_at",
            sa.String(),
            server_default=sa.text("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))"),
            nullable=False,
        ),
    )
    op.create_table(
        "battery_analysis_status",
        sa.Column(
            "battery_id",
            sa.String(36),
            sa.ForeignKey("batteries.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("content_sha256", sa.String(64), nullable=True),
        sa.Column("file_stamp", sa.JSON(), nullable=True),
        sa.Column("state", sa.String(), server_default="queued", nullable=False),
        sa.Column("error", sa.String(), nullable=True),
        sa.Column(
            "updated_at",
            sa.String(),
            server_default=sa.text("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))"),
            nullable=False,
        ),
    )
    op.create_table(
        "battery_cycle_caches",
        sa.Column(
            "content_sha256",
            sa.String(64),
            sa.ForeignKey("battery_analyses.content_sha256", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("kind", sa.String(), primary_key=True),
        sa.Column("params_hash", sa.String(64), primary_key=True),
        sa.Column("cycle", sa.Integer(), primary_key=True),
        sa.Column("payload", sa.JSON(), nullable=False),
        sa.Column(
            "created_at",
            sa.String(),
            server_default=sa.text("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))"),
            nullable=False,
        ),
        sa.CheckConstraint("kind IN ('samples','incremental')", name="ck_cycle_cache_kind"),
    )


def downgrade() -> None:
    op.drop_table("battery_cycle_caches")
    op.drop_table("battery_analysis_status")
    op.drop_table("battery_analyses")
