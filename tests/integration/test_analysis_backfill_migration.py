"""Migration 0029 backfills one index record for pre-record analyses."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine

from batteryland.db.migrations.integrity import MIGRATIONS_DIRECTORY

BASE_REVISION = "0028_remove_installed_bundles"
HEAD_REVISION = "0029_backfill_analysis_index_run"

EARLIEST = "2026-12-05T02:19:38.510061+00:00"
LATEST = "2026-12-05T02:59:31.401959+00:00"

EXPECTED_PARAMS = {"source_ids": None, "force": False, "backfilled": True}
EXPECTED_COVERAGE = {"analyzed": 2, "failed": 1, "pending": 1, "total": 4}
EXPECTED_SOURCES = [
    {
        "source_id": "source-a",
        "name": "Alpha",
        "total": 3,
        "analyzed": 2,
        "failed": 1,
        "pending": 0,
    },
    {
        "source_id": "source-b",
        "name": "Beta",
        "total": 1,
        "analyzed": 0,
        "failed": 0,
        "pending": 1,
    },
]
EXPECTED_SUMMARY = "分析索引完成：已分析 2 / 4 块电池"


def config_for(data_dir: Path) -> Config:
    config = Config()
    config.set_main_option("script_location", str(MIGRATIONS_DIRECTORY))
    config.attributes["data_dir"] = str(data_dir)
    return config


def upgrade(engine, config: Config, revision: str = HEAD_REVISION) -> None:
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, revision)


def downgrade(engine, config: Config, revision: str = BASE_REVISION) -> None:
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.downgrade(config, revision)


def insert_status_fixture(engine) -> None:
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "INSERT INTO data_sources (id,name,root_alias) VALUES ('source-a','Alpha','a')"
        )
        connection.exec_driver_sql(
            "INSERT INTO data_sources (id,name,root_alias) VALUES ('source-b','Beta','b')"
        )
        for battery_id, source_id in (
            ("battery-a1", "source-a"),
            ("battery-a2", "source-a"),
            ("battery-a3", "source-a"),
            ("battery-b1", "source-b"),
        ):
            connection.exec_driver_sql(
                "INSERT INTO batteries (id,source_id,file_name) VALUES (?,?,?)",
                (battery_id, source_id, f"{battery_id}.pkl"),
            )
        for battery_id, state, updated_at in (
            ("battery-a1", "ready", EARLIEST),
            ("battery-a2", "ready", LATEST),
            ("battery-a3", "failed", "2026-12-05T02:30:00.000000+00:00"),
            ("battery-b1", "queued", "2026-12-05T02:40:00.000000+00:00"),
        ):
            connection.exec_driver_sql(
                "INSERT INTO battery_analysis_status (battery_id,state,updated_at) VALUES (?,?,?)",
                (battery_id, state, updated_at),
            )


def insert_real_index_run(engine, run_id: str = "real-run") -> None:
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "INSERT INTO analysis_runs "
            "(id,kind,title,state,params,scheduler_job_id) "
            "VALUES (?,'battery_index','真实索引','succeeded','{}','job-1')",
            (run_id,),
        )


def insert_real_failed_rerun_with_copied_params(engine) -> None:
    """A real job record can inherit backfilled params when submit fails."""
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "INSERT INTO analysis_runs (id,kind,title,state,params) "
            "VALUES ('failed-rerun','battery_index','分析索引','failed',?)",
            ('{"source_ids": null, "force": false, "backfilled": true}',),
        )


def runs(engine) -> list[dict[str, Any]]:
    with engine.connect() as connection:
        rows = connection.exec_driver_sql("SELECT * FROM analysis_runs ORDER BY id").mappings()
        return [dict(row) for row in rows]


def assert_backfilled_row(row: dict[str, Any]) -> None:
    assert row["kind"] == "battery_index"
    assert row["title"] == "分析索引（补录）"
    assert row["state"] == "succeeded"
    assert row["progress_unit"] == "块电池"
    assert row["progress_done"] == 2
    assert row["progress_total"] == 4
    assert json.loads(row["params"]) == EXPECTED_PARAMS
    assert row["scheduler_job_id"] is None
    assert row["error"] is None
    assert row["archived_at"] is None
    assert row["started_at"] == EARLIEST
    assert row["finished_at"] == LATEST
    assert row["created_at"] == LATEST
    assert row["summary"] == EXPECTED_SUMMARY
    result = json.loads(row["result"])
    assert result["coverage"] == EXPECTED_COVERAGE
    assert result["sources"] == EXPECTED_SOURCES
    assert result["job"] == {"total": 4, "done": 2}


def test_empty_status_table_adds_nothing(tmp_path: Path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'platform.sqlite'}")
    config = config_for(tmp_path)

    upgrade(engine, config, BASE_REVISION)
    upgrade(engine, config)
    assert runs(engine) == []
    engine.dispose()


def test_analysed_statuses_get_one_completed_index_record(tmp_path: Path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'platform.sqlite'}")
    config = config_for(tmp_path)
    upgrade(engine, config, BASE_REVISION)
    insert_status_fixture(engine)

    upgrade(engine, config)
    rows = runs(engine)
    assert len(rows) == 1
    assert_backfilled_row(rows[0])
    backfilled_id = rows[0]["id"]

    # A plain second upgrade is a no-op, and forcing 0029 to run again while the
    # backfilled row exists inserts nothing and keeps the row unchanged.
    upgrade(engine, config)
    with engine.begin() as connection:
        connection.exec_driver_sql("UPDATE alembic_version SET version_num = ?", (BASE_REVISION,))
    upgrade(engine, config)
    rows = runs(engine)
    assert len(rows) == 1
    assert rows[0]["id"] == backfilled_id
    assert_backfilled_row(rows[0])
    engine.dispose()


def test_an_existing_real_index_record_is_left_untouched(tmp_path: Path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'platform.sqlite'}")
    config = config_for(tmp_path)
    upgrade(engine, config, BASE_REVISION)
    insert_status_fixture(engine)
    insert_real_index_run(engine)

    upgrade(engine, config)
    rows = runs(engine)
    assert [row["id"] for row in rows] == ["real-run"]
    assert rows[0]["title"] == "真实索引"
    engine.dispose()


def test_downgrade_removes_only_the_backfilled_record_and_upgrade_reproduces_it(
    tmp_path: Path,
) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'platform.sqlite'}")
    config = config_for(tmp_path)
    upgrade(engine, config, BASE_REVISION)
    insert_status_fixture(engine)
    upgrade(engine, config)
    insert_real_index_run(engine)
    insert_real_failed_rerun_with_copied_params(engine)

    downgrade(engine, config)
    rows = runs(engine)
    assert [row["id"] for row in rows] == ["failed-rerun", "real-run"]

    # Remove the real records while still at 0028 so the next upgrade
    # reproduces the backfilled record.
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "DELETE FROM analysis_runs WHERE id IN ('failed-rerun', 'real-run')"
        )
    upgrade(engine, config)
    rows = runs(engine)
    assert len(rows) == 1
    assert rows[0]["id"] != "real-run"
    assert_backfilled_row(rows[0])
    engine.dispose()
