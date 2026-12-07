"""Add the installed-bundle registry.

A bundle id may keep several versions for reruns, but at most one version of an
id may be active.  Stage 0 only reads this table; installation and activation
write it in a later stage.  No existing row or table is touched.
"""

import sqlalchemy as sa
from alembic import op

revision = "0027_installed_bundles"
down_revision = "0026_execution_receipts"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "installed_bundles",
        sa.Column("id", sa.String(length=200), nullable=False),
        sa.Column("version", sa.String(length=100), nullable=False),
        sa.Column("manifest_sha256", sa.String(length=64), nullable=False),
        sa.Column("source", sa.String(), nullable=False),
        sa.Column("source_ref", sa.String(), nullable=True),
        sa.Column("enabled", sa.Boolean(), server_default="0", nullable=False),
        sa.Column("active", sa.Boolean(), server_default="0", nullable=False),
        sa.Column("permissions", sa.JSON(), server_default="{}", nullable=False),
        sa.Column("settings", sa.JSON(), server_default="{}", nullable=False),
        sa.Column("host_api", sa.String(), nullable=False),
        sa.Column("status", sa.String(), server_default="installed", nullable=False),
        sa.Column("last_error", sa.String(), nullable=True),
        sa.Column(
            "installed_at",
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
        sa.PrimaryKeyConstraint("id", "version"),
    )
    op.create_index(
        "ix_installed_bundle_active",
        "installed_bundles",
        ["id"],
        unique=True,
        sqlite_where=sa.text("active = 1"),
    )
    op.create_index("ix_installed_bundle_updated_at", "installed_bundles", ["updated_at"])


def downgrade() -> None:
    op.drop_index("ix_installed_bundle_updated_at", table_name="installed_bundles")
    op.drop_index("ix_installed_bundle_active", table_name="installed_bundles")
    op.drop_table("installed_bundles")
