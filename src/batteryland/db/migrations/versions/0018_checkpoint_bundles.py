"""Manage weights as checkpoint bundles and bind them to validated inputs."""

import sqlalchemy as sa
from alembic import op

revision = "0018_checkpoint_bundles"
down_revision = "0017_analysis_valid_discharge_points"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "checkpoint_bundles",
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("description", sa.String(), server_default="", nullable=False),
        sa.Column("component_id", sa.String(length=36), nullable=True),
        sa.Column("model_type", sa.String(), nullable=True),
        sa.Column("model_params", sa.JSON(), nullable=True),
        sa.Column("origin", sa.String(), nullable=False),
        sa.Column("source_experiment_id", sa.String(length=36), nullable=True),
        sa.Column("relative_key", sa.String(), nullable=False),
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column(
            "created_at",
            sa.String(),
            server_default=sa.text("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["component_id"], ["components.id"]),
        sa.ForeignKeyConstraint(["source_experiment_id"], ["experiments.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("relative_key"),
    )
    op.create_index("ix_checkpoint_bundle_component", "checkpoint_bundles", ["component_id"])
    op.create_index("ix_checkpoint_bundle_source", "checkpoint_bundles", ["source_experiment_id"])
    op.create_table(
        "checkpoint_bundle_files",
        sa.Column("bundle_id", sa.String(length=36), nullable=False),
        sa.Column("role", sa.String(), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("relative_key", sa.String(), nullable=False),
        sa.Column("sha256", sa.String(), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(["bundle_id"], ["checkpoint_bundles.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("bundle_id", "role"),
    )
    op.create_index("ix_checkpoint_file_sha", "checkpoint_bundle_files", ["sha256"])
    op.add_column(
        "validated_inputs",
        sa.Column("checkpoint_bundle_id", sa.String(length=36), nullable=True),
    )
    op.create_index("ix_validated_input_checkpoint", "validated_inputs", ["checkpoint_bundle_id"])


def downgrade() -> None:
    op.drop_index("ix_validated_input_checkpoint", "validated_inputs")
    op.drop_column("validated_inputs", "checkpoint_bundle_id")
    op.drop_index("ix_checkpoint_file_sha", "checkpoint_bundle_files")
    op.drop_table("checkpoint_bundle_files")
    op.drop_index("ix_checkpoint_bundle_source", "checkpoint_bundles")
    op.drop_index("ix_checkpoint_bundle_component", "checkpoint_bundles")
    op.drop_table("checkpoint_bundles")
