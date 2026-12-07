"""Persist the user-visible history of battery index and domain-shift analyses.

Each run keeps its request parameters, lifecycle state and (when available) the
full result or a summary of the index coverage. Index runs link to the scheduler
job that executes them; the job stays the source of truth until it terminates.
Archiving stamps ``archived_at`` instead of deleting the record. No existing row
is rewritten.
"""

import sqlalchemy as sa
from alembic import op

revision = "0024_analysis_runs"
down_revision = "0023_operation_logs_and_cleared_jobs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "analysis_runs",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column(
            "created_at",
            sa.String(),
            server_default=sa.text("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))"),
            nullable=False,
        ),
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("title", sa.String(), nullable=False),
        sa.Column("state", sa.String(), server_default="queued", nullable=False),
        sa.Column("progress_done", sa.Integer(), server_default="0", nullable=False),
        sa.Column("progress_total", sa.Integer(), server_default="0", nullable=False),
        sa.Column("progress_unit", sa.String(), nullable=True),
        sa.Column("params", sa.JSON(), server_default="{}", nullable=False),
        sa.Column("result", sa.JSON(), nullable=True),
        sa.Column("summary", sa.String(), nullable=True),
        sa.Column("error", sa.String(), nullable=True),
        sa.Column("scheduler_job_id", sa.String(length=64), nullable=True),
        sa.Column("started_at", sa.String(), nullable=True),
        sa.Column("finished_at", sa.String(), nullable=True),
        sa.Column("archived_at", sa.String(), nullable=True),
        sa.CheckConstraint(
            "kind IN ('battery_index','domain_shift')",
            name="ck_analysis_run_kind",
        ),
        sa.CheckConstraint(
            "state IN ('queued','running','paused','succeeded','failed','cancelled')",
            name="ck_analysis_run_state",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_analysis_run_created_at", "analysis_runs", ["created_at"])
    op.create_index("ix_analysis_run_kind_created_at", "analysis_runs", ["kind", "created_at"])
    op.create_index("ix_analysis_run_archived_at", "analysis_runs", ["archived_at"])


def downgrade() -> None:
    op.drop_index("ix_analysis_run_archived_at", table_name="analysis_runs")
    op.drop_index("ix_analysis_run_kind_created_at", table_name="analysis_runs")
    op.drop_index("ix_analysis_run_created_at", table_name="analysis_runs")
    op.drop_table("analysis_runs")
