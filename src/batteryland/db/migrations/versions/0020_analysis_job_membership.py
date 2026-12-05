"""Persist analysis index job membership and the current job pointer.

Progress used to live only in ``AnalysisService`` memory, so a restart paused an
index job and a resume restarted its counters from the remaining batteries. The
status rows now carry the job that claimed each battery and its outcome, and a
single-row table points at the job whose counters the API should report.
"""

import sqlalchemy as sa
from alembic import op

revision = "0020_analysis_job_membership"
down_revision = "0019_component_states"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "battery_analysis_status",
        sa.Column("job_id", sa.String(64), nullable=True),
    )
    op.add_column(
        "battery_analysis_status",
        sa.Column("job_outcome", sa.String(), nullable=True),
    )
    op.create_index(
        "ix_battery_analysis_status_job",
        "battery_analysis_status",
        ["job_id", "job_outcome"],
    )
    op.create_table(
        "analysis_job_scope",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("job_id", sa.String(64), nullable=True),
        sa.Column(
            "updated_at",
            sa.String(),
            server_default=sa.text("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))"),
            nullable=False,
        ),
    )
    op.execute("INSERT INTO analysis_job_scope (id, job_id) VALUES (1, NULL)")


def downgrade() -> None:
    op.drop_table("analysis_job_scope")
    op.drop_index("ix_battery_analysis_status_job", table_name="battery_analysis_status")
    op.drop_column("battery_analysis_status", "job_outcome")
    op.drop_column("battery_analysis_status", "job_id")
