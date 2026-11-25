"""Link versioned datasets back to the saved selection they were built from."""

import json

import sqlalchemy as sa
from alembic import op

revision = "0013_split_dataset_link"
down_revision = "0012_trainable_dataset_catalog"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("splits") as batch:
        batch.add_column(sa.Column("logical_dataset_id", sa.String(36), nullable=True))
        batch.create_foreign_key(
            "fk_splits_logical_dataset",
            "logical_datasets",
            ["logical_dataset_id"],
            ["id"],
            ondelete="SET NULL",
        )
        batch.create_index("ix_split_logical_dataset", ["logical_dataset_id"])

    # Payloads written before this migration still carry the optional selection reference.
    connection = op.get_bind()
    rows = connection.execute(
        sa.text("SELECT id, head_document_id FROM splits WHERE head_document_id IS NOT NULL")
    ).mappings()
    for row in rows:
        payload = connection.scalar(
            sa.text("SELECT payload FROM document_versions WHERE id = :document_id"),
            {"document_id": row["head_document_id"]},
        )
        if not payload:
            continue
        value = json.loads(payload) if isinstance(payload, str) else payload
        identity = value.get("logical_dataset_id")
        if not identity:
            continue
        exists = connection.scalar(
            sa.text("SELECT 1 FROM logical_datasets WHERE id = :identity"), {"identity": identity}
        )
        if exists:
            connection.execute(
                sa.text("UPDATE splits SET logical_dataset_id = :identity WHERE id = :id"),
                {"identity": identity, "id": row["id"]},
            )


def downgrade() -> None:
    with op.batch_alter_table("splits") as batch:
        batch.drop_index("ix_split_logical_dataset")
        batch.drop_constraint("fk_splits_logical_dataset", type_="foreignkey")
        batch.drop_column("logical_dataset_id")
