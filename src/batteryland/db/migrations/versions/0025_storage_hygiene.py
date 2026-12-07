"""Data hygiene and lookup indexes for the platform database.

Three corrections remove rows or references that no code reads correctly:

* Uploaded checkpoint files were recorded with keys relative to ``checkpoints/``
  while artifact downloads resolve keys against the data directory.  Existing
  rows are rewritten to ``checkpoints/<bundle>/<file>`` only when the file is
  present at that location; rows whose file is missing stay untouched and are
  counted in the migration log.
* ``metrics.record_type='final'`` rows are not read anywhere (comparisons read
  the result document), so they are deleted.
* ``experiment_draft`` documents whose experiment no longer exists are left over
  from experiment deletion and are deleted.

The downgrade restores the indexes as they were but deliberately does not
recreate the three kinds of removed data: wrong or unread data should not come
back.  Run the upgrade on a database copy before applying it in place.
"""

from __future__ import annotations

import logging
from pathlib import Path

import sqlalchemy as sa
from alembic import context, op

revision = "0025_storage_hygiene"
down_revision = "0024_analysis_runs"
branch_labels = None
depends_on = None

logger = logging.getLogger("alembic.runtime.migration")

_OLD_QUERY_INDEXES = (
    "ix_experiment_query_source_id",
    "ix_experiment_query_split_id",
    "ix_experiment_query_model_type",
    "ix_experiment_query_task_type",
    "ix_experiment_query_requested_device",
)
_OLD_QUERY_COLUMNS = {
    "ix_experiment_query_source_id": "source_id",
    "ix_experiment_query_split_id": "split_id",
    "ix_experiment_query_model_type": "model_type",
    "ix_experiment_query_task_type": "task_type",
    "ix_experiment_query_requested_device": "requested_device",
}
_ADDED_INDEXES = (
    ("ix_analysis_run_scheduler_job", "analysis_runs"),
    ("ix_analysis_run_live_kind_created", "analysis_runs"),
    ("ix_battery_file_name", "batteries"),
    ("ix_battery_created", "batteries"),
    ("ix_execution_waiting_queue", "executions"),
    ("ix_split_created", "splits"),
    ("ix_battery_analysis_status_content", "battery_analysis_status"),
    ("ix_resource_snapshot_created_at", "resource_snapshots"),
)


def _data_dir() -> Path | None:
    value = context.config.attributes.get("data_dir")
    return Path(value) if value else None


def _rewrite_uploaded_checkpoint_keys(connection: sa.Connection, data_dir: Path) -> None:
    candidates = connection.execute(
        sa.text(
            "SELECT id, relative_key FROM artifacts "
            "WHERE origin = 'upload' AND kind = 'checkpoint' "
            "AND relative_key NOT LIKE 'checkpoints/%'"
        )
    ).all()
    checkpoints_root = (data_dir / "checkpoints").resolve()
    rewritten = 0
    missing = 0
    for identity, relative_key in candidates:
        key = f"checkpoints/{relative_key}"
        target = data_dir / key
        try:
            path = target.resolve()
        except OSError:
            missing += 1
            continue
        if (
            not Path(relative_key).is_absolute()
            and not target.is_symlink()
            and path.is_relative_to(checkpoints_root)
            and path.is_file()
        ):
            connection.execute(
                sa.text("UPDATE artifacts SET relative_key = :key WHERE id = :identity"),
                {"key": key, "identity": identity},
            )
            rewritten += 1
        else:
            missing += 1
    logger.info(
        "Rewrote %d uploaded checkpoint artifact key(s); %d missing file(s) left untouched",
        rewritten,
        missing,
    )


def upgrade() -> None:
    connection = op.get_bind()
    data_dir = _data_dir()
    if data_dir is None:
        raise RuntimeError(
            "Migration 0025 needs the data directory to verify uploaded checkpoint keys; "
            "run it through Database.initialize or set config.attributes['data_dir']"
        )
    _rewrite_uploaded_checkpoint_keys(connection, data_dir)

    final_metrics = connection.exec_driver_sql(
        "DELETE FROM metrics WHERE record_type = 'final'"
    ).rowcount
    orphan_drafts = connection.exec_driver_sql(
        "DELETE FROM document_versions WHERE kind = 'experiment_draft' "
        "AND NOT EXISTS (SELECT 1 FROM experiments WHERE experiments.id = document_versions.owner_id)"
    ).rowcount
    logger.info(
        "Deleted %s final metric row(s) and %s orphan experiment draft document(s)",
        final_metrics,
        orphan_drafts,
    )

    op.drop_index("ix_validated_input_head", table_name="validated_inputs")

    for name in _OLD_QUERY_INDEXES:
        op.drop_index(name, table_name="experiment_queries")
    op.drop_index("ix_experiment_domains", table_name="experiment_queries")
    for name in _OLD_QUERY_INDEXES:
        column = _OLD_QUERY_COLUMNS[name]
        # The list query also constrains experiment_id through its validated
        # input subquery; without it in the index the planner keeps driving
        # from experiments and never searches the expression index.
        op.create_index(
            name,
            "experiment_queries",
            [sa.text(f"lower({column})"), "experiment_id", "created_at"],
        )
    op.create_index(
        "ix_experiment_domains",
        "experiment_queries",
        [sa.text("lower(source_domain)"), sa.text("lower(target_domain)"), "experiment_id"],
    )

    op.create_index("ix_analysis_run_scheduler_job", "analysis_runs", ["scheduler_job_id"])
    op.create_index(
        "ix_analysis_run_live_kind_created",
        "analysis_runs",
        ["kind", "created_at", "id"],
        sqlite_where=sa.text("archived_at IS NULL"),
    )
    op.create_index("ix_battery_file_name", "batteries", ["file_name"])
    op.create_index("ix_battery_created", "batteries", ["created_at", "id"])
    op.create_index(
        "ix_execution_waiting_queue",
        "executions",
        ["queue_order", "experiment_id"],
        sqlite_where=sa.text("cleared_at IS NULL"),
    )
    op.create_index("ix_split_created", "splits", ["created_at", "id"])
    op.create_index(
        "ix_battery_analysis_status_content", "battery_analysis_status", ["content_sha256"]
    )
    op.create_index("ix_resource_snapshot_created_at", "resource_snapshots", ["created_at"])


def downgrade() -> None:
    for name, table in _ADDED_INDEXES:
        op.drop_index(name, table_name=table)

    op.drop_index("ix_experiment_domains", table_name="experiment_queries")
    for name in _OLD_QUERY_INDEXES:
        op.drop_index(name, table_name="experiment_queries")
    for name in _OLD_QUERY_INDEXES:
        column = _OLD_QUERY_COLUMNS[name]
        op.create_index(name, "experiment_queries", [column, "created_at"])
    op.create_index(
        "ix_experiment_domains", "experiment_queries", ["source_domain", "target_domain"]
    )

    op.create_index("ix_validated_input_head", "validated_inputs", ["experiment_id", "version"])
    # The three data corrections are intentionally not reversed.
