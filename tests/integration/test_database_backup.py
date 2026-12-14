"""Startup backups and post-migration maintenance for the SQLite database."""

import shutil
import sqlite3
from pathlib import Path

import pytest
from alembic import command
from sqlalchemy import event

from batteryland.db.database import Database
from batteryland.db.migrations.integrity import MigrationIntegrityError, migration_config
from tests.app_support import open_database

BASE_REVISION = "0024_analysis_runs"


def build_at_base(path: Path) -> Database:
    database = Database(path)
    config = migration_config()
    config.attributes["data_dir"] = str(path.parent.resolve())
    with database.engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, BASE_REVISION)
    return database


def backup_files(path: Path) -> list[Path]:
    return sorted((path.parent / "backups").glob("platform-*-pre-*.sqlite"))


def test_pending_migration_takes_a_consistent_backup_then_upgrades(tmp_path: Path) -> None:
    path = tmp_path / "platform.sqlite"
    database = build_at_base(path)
    database.engine.dispose()

    database = open_database(path)
    database.engine.dispose()

    backups = backup_files(path)
    assert len(backups) == 1
    assert f"-pre-{BASE_REVISION}.sqlite" in backups[0].name
    # The snapshot is a complete database that still carries the old revision.
    snapshot = sqlite3.connect(backups[0])
    try:
        assert (
            snapshot.execute("SELECT version_num FROM alembic_version").fetchone()[0]
            == BASE_REVISION
        )
        assert snapshot.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    finally:
        snapshot.close()


def test_already_at_head_takes_no_backup(tmp_path: Path) -> None:
    path = tmp_path / "platform.sqlite"
    database = open_database(path)
    shutil.rmtree(path.parent / "backups", ignore_errors=True)
    database.initialize()
    database.engine.dispose()

    assert not (path.parent / "backups").exists()


def test_unknown_revision_does_not_rotate_previous_backups(tmp_path: Path) -> None:
    path = tmp_path / "platform.sqlite"
    database = open_database(path)
    with database.engine.begin() as connection:
        connection.exec_driver_sql("UPDATE alembic_version SET version_num = 'future_revision'")
    backups = tmp_path / "backups"
    backups.mkdir(exist_ok=True)
    for stamp in ("20200101", "20210101"):
        (backups / f"platform-{stamp}-pre-0029.sqlite").write_bytes(b"saved")
    previous = backup_files(path)
    with pytest.raises(MigrationIntegrityError, match="future_revision"):
        database.initialize()
    database.engine.dispose()
    assert backup_files(path) == previous


def test_backup_keeps_the_two_newest_files(tmp_path: Path) -> None:
    path = tmp_path / "platform.sqlite"
    database = build_at_base(path)
    database.engine.dispose()

    backups = path.parent / "backups"
    backups.mkdir()
    for stamp in ("20200101T000000.000000Z", "20210101T000000.000000Z", "20220101T000000.000000Z"):
        (backups / f"platform-{stamp}-pre-0020_old.sqlite").write_bytes(b"old")

    database = open_database(path)
    database.engine.dispose()

    kept = backup_files(path)
    assert len(kept) == 2
    assert kept[0].name.startswith("platform-20220101T000000.000000Z")
    assert f"-pre-{BASE_REVISION}.sqlite" in kept[1].name
    assert not (backups / "platform-20200101T000000.000000Z-pre-0020_old.sqlite").exists()


def test_failed_backup_blocks_the_upgrade_and_explains_why(tmp_path: Path) -> None:
    path = tmp_path / "platform.sqlite"
    database = build_at_base(path)
    database.engine.dispose()
    (path.parent / "backups").write_text("not a directory")

    database = Database(path)
    with pytest.raises(RuntimeError) as failure:
        database.initialize()
    database.engine.dispose()

    message = str(failure.value)
    assert "Could not back up the database" in message
    assert BASE_REVISION in message
    assert "the upgrade was not started" in message

    connection = sqlite3.connect(path)
    try:
        assert (
            connection.execute("SELECT version_num FROM alembic_version").fetchone()[0]
            == BASE_REVISION
        )
    finally:
        connection.close()


def test_startup_issues_pragma_optimize_once(tmp_path: Path) -> None:
    database = Database(tmp_path / "platform.sqlite")
    statements: list[str] = []

    def record(connection, cursor, statement, parameters, context, executemany) -> None:
        statements.append(str(statement))

    event.listen(database.engine, "before_cursor_execute", record)
    database.initialize()
    database.engine.dispose()

    assert any(statement.strip().lower().startswith("pragma optimize") for statement in statements)
