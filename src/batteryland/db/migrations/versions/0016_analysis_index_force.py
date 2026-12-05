"""Remember whether an index job rebuilds every battery or only stale ones."""

import sqlalchemy as sa
from alembic import op

revision = "0016_analysis_index_force"
down_revision = "0015_scheduler_jobs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "jobs",
        sa.Column("force", sa.Boolean(), server_default=sa.text("0"), nullable=False),
    )


def downgrade() -> None:
    op.drop_column("jobs", "force")
