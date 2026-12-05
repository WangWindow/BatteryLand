"""Persist scheduler jobs so background index builds survive a restart."""

import sqlalchemy as sa
from alembic import op

revision = "0015_scheduler_jobs"
down_revision = "0014_battery_analysis_cache"
branch_labels = None
depends_on = None

LIVE_STATES = "'queued','starting','running','pausing','paused'"


def upgrade() -> None:
    op.create_table(
        "jobs",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "created_at",
            sa.String(),
            server_default=sa.text("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))"),
            nullable=False,
        ),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("state", sa.String(), server_default="queued", nullable=False),
        sa.Column("requested_source_ids", sa.JSON(), nullable=True),
        sa.Column("progress", sa.JSON(), nullable=True),
        sa.Column("error", sa.String(), nullable=True),
        sa.Column("started_at", sa.String(), nullable=True),
        sa.Column("finished_at", sa.String(), nullable=True),
        sa.CheckConstraint("kind IN ('analysis_index')", name="ck_scheduler_job_kind"),
        sa.CheckConstraint(
            "state IN ('queued','starting','running','pausing','paused',"
            "'succeeded','failed','cancelled')",
            name="ck_scheduler_job_state",
        ),
    )
    op.create_index("ix_scheduler_job_state_created", "jobs", ["state", "created_at"])
    op.create_index(
        "ix_scheduler_job_live",
        "jobs",
        ["kind"],
        unique=True,
        sqlite_where=sa.text(f"state IN ({LIVE_STATES})"),
    )


def downgrade() -> None:
    op.drop_index("ix_scheduler_job_live", table_name="jobs")
    op.drop_index("ix_scheduler_job_state_created", table_name="jobs")
    op.drop_table("jobs")
