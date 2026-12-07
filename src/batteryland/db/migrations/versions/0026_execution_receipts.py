"""Store the prepare receipt beside the execution row.

The process receipt was already written to ``executions.receipt`` when the
``started`` event was applied, but the prepare receipt lived only in the file
journal.  The file remains the write-ahead copy; the row becomes the source of
truth.  Existing rows stay NULL until the startup reconciliation verifies the
file copy and fills them in.
"""

import sqlalchemy as sa
from alembic import op

revision = "0026_execution_receipts"
down_revision = "0025_storage_hygiene"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("executions") as batch_op:
        batch_op.add_column(sa.Column("prepare_receipt", sa.JSON(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("executions") as batch_op:
        batch_op.drop_column("prepare_receipt")
