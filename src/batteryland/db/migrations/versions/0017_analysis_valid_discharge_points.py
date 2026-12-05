"""Store the discharge point count needed by overview classifications."""

import sqlalchemy as sa
from alembic import op

revision = "0017_analysis_valid_discharge_points"
down_revision = "0016_analysis_index_force"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "battery_analyses",
        sa.Column(
            "valid_discharge_points",
            sa.Integer(),
            server_default="0",
            nullable=False,
        ),
    )
    op.execute(
        """
        UPDATE battery_analyses
        SET valid_discharge_points = (
            SELECT count(*)
            FROM json_each(battery_analyses.cycles, '$.discharge_ah') AS point
            WHERE point.type IN ('integer', 'real') AND point.value > 0
        )
        WHERE json_valid(battery_analyses.cycles)
        """
    )


def downgrade() -> None:
    op.drop_column("battery_analyses", "valid_discharge_points")
