"""Archive finished scheduler jobs and add the append-only operation log.

Clearing a terminal job stamps ``cleared_at`` on its execution or scheduler job
row; the experiment, its results, logs and weights and the analysis index
records are never deleted.  ``operation_logs`` records user-visible actions
without foreign keys so pruning it later cannot affect source records.  No
existing row is rewritten.
"""

import sqlalchemy as sa
from alembic import op

revision = "0023_operation_logs_and_cleared_jobs"
down_revision = "0022_federated_experiment_reference"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("executions") as batch_op:
        batch_op.add_column(sa.Column("cleared_at", sa.String(), nullable=True))
        batch_op.create_index("ix_execution_cleared_at", ["cleared_at"])
    with op.batch_alter_table("jobs") as batch_op:
        batch_op.add_column(sa.Column("cleared_at", sa.String(), nullable=True))
        batch_op.create_index("ix_scheduler_job_cleared_at", ["cleared_at"])

    op.create_table(
        "operation_logs",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column(
            "created_at",
            sa.String(),
            server_default=sa.text("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))"),
            nullable=False,
        ),
        sa.Column("category", sa.String(), nullable=False),
        sa.Column("action", sa.String(), nullable=False),
        sa.Column("target_kind", sa.String(), nullable=False),
        sa.Column("target_id", sa.String(), nullable=True),
        sa.Column("target_name", sa.String(), nullable=True),
        sa.Column("summary", sa.String(), nullable=False),
        sa.Column("detail", sa.JSON(), server_default="{}", nullable=False),
        sa.Column("actor", sa.String(), nullable=True),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_operation_log_created_at", "operation_logs", ["created_at"])
    op.create_index("ix_operation_log_category", "operation_logs", ["category", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_operation_log_category", table_name="operation_logs")
    op.drop_index("ix_operation_log_created_at", table_name="operation_logs")
    op.drop_table("operation_logs")
    with op.batch_alter_table("jobs") as batch_op:
        batch_op.drop_index("ix_scheduler_job_cleared_at")
        batch_op.drop_column("cleared_at")
    with op.batch_alter_table("executions") as batch_op:
        batch_op.drop_index("ix_execution_cleared_at")
        batch_op.drop_column("cleared_at")
