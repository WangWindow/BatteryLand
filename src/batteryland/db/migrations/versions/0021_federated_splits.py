"""Persist versioned federated client partitions.

A federated split is a separate dataset artifact: it keeps the shared val/test
partitions plus one member list per client.  The content hash is unique so
creating the same partition again returns the stored row instead of a copy.
"""

import sqlalchemy as sa
from alembic import op

revision = "0021_federated_splits"
down_revision = "0020_analysis_job_membership"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "federated_splits",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column(
            "created_at",
            sa.String(),
            server_default=sa.text("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))"),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.String(),
            server_default=sa.text("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))"),
            nullable=False,
        ),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("dataset", sa.String(), nullable=False),
        sa.Column("base_split_id", sa.String(length=36), nullable=True),
        sa.Column("base_split_version", sa.Integer(), nullable=True),
        sa.Column("content_hash", sa.String(length=64), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False),
        sa.Column("method", sa.String(), nullable=False),
        sa.Column("seed", sa.Integer(), nullable=False),
        sa.Column("client_count", sa.Integer(), nullable=False),
        sa.Column("ratio", sa.Float(), nullable=True),
        sa.Column("alpha", sa.Float(), nullable=True),
        sa.Column("revision", sa.Integer(), server_default="1", nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("content_hash"),
    )
    op.create_index("ix_federated_split_dataset", "federated_splits", ["dataset"])
    op.create_index(
        "ix_federated_split_base",
        "federated_splits",
        ["base_split_id", "base_split_version"],
    )


def downgrade() -> None:
    op.drop_index("ix_federated_split_base", table_name="federated_splits")
    op.drop_index("ix_federated_split_dataset", table_name="federated_splits")
    op.drop_table("federated_splits")
