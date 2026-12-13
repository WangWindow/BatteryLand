"""Give analyses made before analysis-run records existed one index record.

The battery index could analyse batteries before ``analysis_runs`` was
introduced, so such a database has ``battery_analysis_status`` rows but no
record on the analysis-runs page.  This migration inserts one completed
``battery_index`` record describing the existing analyses, marked with
``params.backfilled = true`` so the downgrade can remove exactly that row and
never a record created by a real job.

Insertion only happens when there is at least one status row and no
``battery_index`` record at all.  Counts and timestamps come from
``battery_analysis_status``; the result uses the same coverage/sources/job
shape a finished index record stores.
"""

from __future__ import annotations

import json
import uuid

from alembic import op

revision = "0029_backfill_analysis_index_run"
down_revision = "0028_remove_installed_bundles"
branch_labels = None
depends_on = None

BACKFILL_PARAMS = {"source_ids": None, "force": False, "backfilled": True}
BACKFILL_TITLE = "分析索引（补录）"
# ANALYSIS_INDEX_UNIT in batteryland.scheduler.states; copied so the migration
# stays independent of application code that may change later.
ANALYSIS_INDEX_UNIT = "块电池"


def upgrade() -> None:
    connection = op.get_bind()
    existing = connection.exec_driver_sql(
        "SELECT 1 FROM analysis_runs WHERE kind = 'battery_index' LIMIT 1"
    ).scalar()
    if existing is not None:
        return

    total = int(
        connection.exec_driver_sql("SELECT count(*) FROM battery_analysis_status").scalar() or 0
    )
    if total == 0:
        return

    analyzed = int(
        connection.exec_driver_sql(
            "SELECT count(*) FROM battery_analysis_status WHERE state = 'ready'"
        ).scalar()
        or 0
    )
    failed = int(
        connection.exec_driver_sql(
            "SELECT count(*) FROM battery_analysis_status WHERE state = 'failed'"
        ).scalar()
        or 0
    )
    pending = max(0, total - analyzed - failed)
    started_at, latest_at = connection.exec_driver_sql(
        "SELECT min(updated_at), max(updated_at) FROM battery_analysis_status"
    ).one()
    sources = [
        {
            "source_id": source_id,
            "name": name,
            "total": int(source_total),
            "analyzed": int(source_analyzed),
            "failed": int(source_failed),
            "pending": max(0, int(source_total) - int(source_analyzed) - int(source_failed)),
        }
        for source_id, name, source_total, source_analyzed, source_failed in (
            connection.exec_driver_sql(
                "SELECT source.id, source.name, count(*), "
                "sum(CASE WHEN status.state = 'ready' THEN 1 ELSE 0 END), "
                "sum(CASE WHEN status.state = 'failed' THEN 1 ELSE 0 END) "
                "FROM battery_analysis_status AS status "
                "JOIN batteries AS battery ON battery.id = status.battery_id "
                "JOIN data_sources AS source ON source.id = battery.source_id "
                "GROUP BY source.id, source.name "
                "ORDER BY source.name, source.id"
            )
        )
    ]
    coverage = {"analyzed": analyzed, "failed": failed, "pending": pending, "total": total}
    summary = f"分析索引完成：已分析 {analyzed} / {total} 块电池"
    result = {
        "coverage": coverage,
        "sources": sources,
        "job": {"total": total, "done": analyzed},
    }
    connection.exec_driver_sql(
        "INSERT INTO analysis_runs "
        "(id, created_at, kind, title, state, progress_done, progress_total, "
        "progress_unit, params, result, summary, error, scheduler_job_id, "
        "started_at, finished_at, archived_at) "
        "VALUES (?, ?, 'battery_index', ?, 'succeeded', ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL)",
        (
            str(uuid.uuid4()),
            latest_at,
            BACKFILL_TITLE,
            analyzed,
            total,
            ANALYSIS_INDEX_UNIT,
            json.dumps(BACKFILL_PARAMS),
            json.dumps(result, ensure_ascii=False),
            summary,
            started_at,
            latest_at,
        ),
    )


def downgrade() -> None:
    # Match the whole stored identity of the row this migration inserts: a real
    # job record never has this title, state and scheduler link together, even
    # when a failed rerun copied the backfilled params verbatim.
    op.get_bind().exec_driver_sql(
        "DELETE FROM analysis_runs "
        "WHERE kind = 'battery_index' "
        "AND title = ? "
        "AND state = 'succeeded' "
        "AND scheduler_job_id IS NULL "
        "AND json_valid(params) "
        "AND json_extract(params, '$.backfilled') = 1",
        (BACKFILL_TITLE,),
    )
