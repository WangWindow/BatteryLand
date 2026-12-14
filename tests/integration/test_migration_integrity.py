import shutil
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine

import batteryland.db.database as database_module
from batteryland.db.database import Database
from batteryland.db.migrations.integrity import (
    MIGRATIONS_DIRECTORY,
    MigrationIntegrityError,
    verify_migrations,
)
from tests.app_support import open_database


def copy_migrations(tmp_path: Path) -> Path:
    target = tmp_path / "migrations"
    shutil.copytree(MIGRATIONS_DIRECTORY, target)
    return target


def config_for(migration_root: Path) -> Config:
    config = Config()
    config.set_main_option("script_location", str(migration_root))
    return config


def upgrade(engine, config: Config) -> None:
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "head")


def verify(engine, config: Config) -> dict:
    with engine.begin() as connection:
        return verify_migrations(config, connection)


def recorded(engine) -> dict[str, str]:
    with engine.begin() as connection:
        return {
            str(row[0]): str(row[1])
            for row in connection.exec_driver_sql(
                "SELECT revision, sha256 FROM migration_checksums"
            )
        }


def test_baseline_is_recorded_once_then_unchanged_files_pass(tmp_path: Path) -> None:
    migrations = copy_migrations(tmp_path)
    config = config_for(migrations)
    engine = create_engine(f"sqlite:///{tmp_path / 'platform.sqlite'}")
    upgrade(engine, config)

    first = verify(engine, config)
    assert first["baseline"] is True
    baseline = recorded(engine)
    assert first["head"] == "0030_client_datasets"
    assert len(baseline) == len(list((migrations / "versions").glob("*.py")))

    second = verify(engine, config)
    assert second["baseline"] is False
    assert second["new"] == 0
    assert recorded(engine) == baseline
    engine.dispose()


def test_an_edited_applied_migration_refuses_to_start(tmp_path: Path) -> None:
    migrations = copy_migrations(tmp_path)
    config = config_for(migrations)
    engine = create_engine(f"sqlite:///{tmp_path / 'platform.sqlite'}")
    upgrade(engine, config)
    verify(engine, config)
    previous = recorded(engine)["0014_battery_analysis_cache"]

    target = migrations / "versions/0014_battery_analysis_cache.py"
    target.write_text(target.read_text() + "\n# edited after it was applied\n")

    with pytest.raises(MigrationIntegrityError) as failure:
        verify(engine, config)
    message = str(failure.value)
    assert "0014_battery_analysis_cache" in message
    assert previous in message
    assert "Refusing to start" in message
    engine.dispose()


def test_a_newly_appended_migration_is_recorded_when_first_seen(tmp_path: Path) -> None:
    migrations = copy_migrations(tmp_path)
    config = config_for(migrations)
    engine = create_engine(f"sqlite:///{tmp_path / 'platform.sqlite'}")
    upgrade(engine, config)
    verify(engine, config)

    appended = migrations / "versions/0031_test_append.py"
    appended.write_text(
        '"""Test-only appended migration."""\n'
        "revision = '0031_test_append'\n"
        "down_revision = '0030_client_datasets'\n"
        "branch_labels = None\n"
        "depends_on = None\n\n"
        "def upgrade() -> None:\n"
        "    pass\n\n"
        "def downgrade() -> None:\n"
        "    pass\n"
    )
    upgrade(engine, config)

    summary = verify(engine, config)
    assert summary["head"] == "0031_test_append"
    assert summary["new"] == 1
    assert "0031_test_append" in recorded(engine)
    engine.dispose()


def test_database_initialize_uses_the_same_guard(tmp_path: Path, monkeypatch) -> None:
    migrations = copy_migrations(tmp_path)
    config = config_for(migrations)
    monkeypatch.setattr(database_module, "migration_config", lambda: config)
    path = tmp_path / "platform.sqlite"

    database = open_database(path)
    database.engine.dispose()

    target = migrations / "versions/0016_analysis_index_force.py"
    target.write_text(target.read_text() + "\n# edited\n")

    with pytest.raises(MigrationIntegrityError):
        Database(path).initialize()


def test_client_dataset_upgrade_preserves_populated_legacy_registry(tmp_path: Path) -> None:
    database = Database(tmp_path / "platform.sqlite")
    config = config_for(MIGRATIONS_DIRECTORY)
    config.attributes["data_dir"] = str(tmp_path)
    with database.engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "0029_backfill_analysis_index_run")
        connection.exec_driver_sql(
            "INSERT INTO federated_splits "
            "(id, name, dataset, content_hash, payload, method, seed, client_count) "
            "VALUES ('legacy', 'old split', 'CALCE', 'hash', '{}', 'random', 0, 2)"
        )

    with pytest.raises(ValueError, match="Legacy federated partitions"):
        database.initialize()

    with database.engine.connect() as connection:
        assert connection.exec_driver_sql("SELECT id FROM federated_splits").scalar() == "legacy"
        assert connection.exec_driver_sql("SELECT version_num FROM alembic_version").scalar() == (
            "0029_backfill_analysis_index_run"
        )
    database.engine.dispose()
