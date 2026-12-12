"""Remove the installed-bundle registry.

The plugin-bundle direction was abandoned, so the table added by 0027 is no
longer used.  The migration stays in the chain because databases that already
applied 0027 must still reach the same schema; dropping the table here keeps
the checksum of an applied migration untouched.  ``downgrade`` recreates the
table exactly as 0027 did so a later downgrade to 0026 can succeed.
"""

import sqlalchemy as sa
from alembic import op

revision = "0028_remove_installed_bundles"
down_revision = "0027_installed_bundles"
branch_labels = None
depends_on = None


def _table_exists() -> bool:
    return sa.inspect(op.get_bind()).has_table("installed_bundles")


def upgrade() -> None:
    if _table_exists():
        # SQLite drops the table's indexes along with it.
        op.drop_table("installed_bundles")


def downgrade() -> None:
    if not _table_exists():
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
