"""Track platform component lifecycle state without rewriting the runtime."""

import sqlalchemy as sa
from alembic import op

revision = "0019_component_states"
down_revision = "0018_checkpoint_bundles"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "component_states",
        sa.Column("scope", sa.String(length=100), nullable=False),
        sa.Column("type", sa.String(length=200), nullable=False),
        sa.Column("disabled", sa.Boolean(), server_default="0", nullable=False),
        sa.Column("deleted", sa.Boolean(), server_default="0", nullable=False),
        sa.Column(
            "updated_at",
            sa.String(),
            server_default=sa.text("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))"),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("scope", "type"),
    )


def downgrade() -> None:
    op.drop_table("component_states")
