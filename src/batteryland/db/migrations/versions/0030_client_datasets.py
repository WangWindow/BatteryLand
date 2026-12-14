"""Keep dataset bindings on federated clients, not on the experiment.

The room controller reads a separate, versioned split for each client. Old
standalone partitions cannot be converted into that form without knowing
which clients owned them. Never discard a populated registry or reference.
"""

from alembic import op

revision = "0030_client_datasets"
down_revision = "0029_backfill_analysis_index_run"
branch_labels = None
depends_on = None


def upgrade() -> None:
    connection = op.get_bind()
    if connection.exec_driver_sql(
        "SELECT EXISTS(SELECT 1 FROM federated_splits) "
        "OR EXISTS(SELECT 1 FROM experiments WHERE federated_split_id IS NOT NULL) "
        "OR EXISTS(SELECT 1 FROM validated_inputs WHERE federated_split_id IS NOT NULL)"
    ).scalar():
        raise ValueError(
            "Legacy federated partitions cannot be associated with individual clients. "
            "Keep this database and set BATTERYLAND_DATA_DIR to a new, empty directory."
        )
    # Native DROP COLUMN preserves incoming foreign keys. A batch table
    # replacement would fire ON DELETE CASCADE for the experiment's children.
    op.drop_index("ix_experiment_federated_split", table_name="experiments")
    op.drop_index("ix_validated_input_federated_split", table_name="validated_inputs")
    op.execute("ALTER TABLE experiments DROP COLUMN federated_split_id")
    op.execute("ALTER TABLE validated_inputs DROP COLUMN federated_split_id")
    op.drop_table("federated_splits")
    op.create_index("ix_validated_input_provider", "validated_inputs", ["provider_commit"])


def downgrade() -> None:
    raise RuntimeError("Restore the pre-upgrade SQLite backup to recover the old partition schema.")
