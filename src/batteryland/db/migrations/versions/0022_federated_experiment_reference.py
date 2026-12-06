"""Reference a federated split from a validated input and its experiment.

Federated splits are immutable and are referenced by id only, so these columns
carry no version and deliberately no foreign key: history stays readable after
a federated split is deleted, and a draft then fails validation instead of
losing its identity.
"""

import sqlalchemy as sa
from alembic import op

revision = "0022_federated_experiment_reference"
down_revision = "0021_federated_splits"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("validated_inputs") as batch_op:
        batch_op.add_column(sa.Column("federated_split_id", sa.String(length=36), nullable=True))
        batch_op.create_index("ix_validated_input_federated_split", ["federated_split_id"])
    with op.batch_alter_table("experiments") as batch_op:
        batch_op.add_column(sa.Column("federated_split_id", sa.String(length=36), nullable=True))
        batch_op.create_index("ix_experiment_federated_split", ["federated_split_id"])


def downgrade() -> None:
    with op.batch_alter_table("experiments") as batch_op:
        batch_op.drop_index("ix_experiment_federated_split")
        batch_op.drop_column("federated_split_id")
    with op.batch_alter_table("validated_inputs") as batch_op:
        batch_op.drop_index("ix_validated_input_federated_split")
        batch_op.drop_column("federated_split_id")
