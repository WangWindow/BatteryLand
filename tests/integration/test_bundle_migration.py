from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine
from sqlalchemy.exc import IntegrityError

from batteryland.db.migrations.integrity import MIGRATIONS_DIRECTORY
from batteryland.db.models import Base

BASE_REVISION = "0026_execution_receipts"
HEAD_REVISION = "0027_installed_bundles"


def config_for(data_dir: Path) -> Config:
    config = Config()
    config.set_main_option("script_location", str(MIGRATIONS_DIRECTORY))
    config.attributes["data_dir"] = str(data_dir)
    return config


def upgrade(engine, config: Config, revision: str) -> None:
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, revision)


def downgrade(engine, config: Config, revision: str) -> None:
    with engine.begin() as connection:
        config.attributes["connection"] = connection
        command.downgrade(config, revision)


def table_columns(engine) -> dict[str, tuple[str, bool, int]]:
    with engine.connect() as connection:
        rows = connection.exec_driver_sql("PRAGMA table_info(installed_bundles)").all()
    return {
        str(name): (str(kind), not bool(notnull), int(pk)) for _, name, kind, notnull, _, pk in rows
    }


def insert(engine, version: str, *, active: bool) -> None:
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "INSERT INTO installed_bundles "
            "(id,version,manifest_sha256,source,source_ref,enabled,active,permissions,"
            "settings,host_api,status) VALUES "
            "('batteryland.hello',?,?,?,NULL,?,?,?,?,?,?)",
            (
                version,
                "a" * 64,
                "directory",
                int(active),
                int(active),
                "{}",
                "{}",
                ">=1.0 <2.0",
                "installed",
            ),
        )


def test_upgrade_adds_the_registry_without_touching_existing_tables(tmp_path: Path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'platform.sqlite'}")
    config = config_for(tmp_path)
    upgrade(engine, config, BASE_REVISION)
    with engine.connect() as connection:
        assert (
            connection.exec_driver_sql(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='installed_bundles'"
            ).scalar()
            is None
        )

    upgrade(engine, config, HEAD_REVISION)

    columns = table_columns(engine)
    assert set(columns) == {
        "id",
        "version",
        "manifest_sha256",
        "source",
        "source_ref",
        "enabled",
        "active",
        "permissions",
        "settings",
        "host_api",
        "status",
        "last_error",
        "installed_at",
        "updated_at",
    }
    assert columns["id"][2] == 1
    assert columns["version"][2] == 2
    assert columns["manifest_sha256"] == ("VARCHAR(64)", False, 0)
    assert columns["source_ref"][1] is True
    assert columns["last_error"][1] is True
    assert columns["installed_at"][1] is False
    assert {column.name for column in Base.metadata.tables["installed_bundles"].columns} == set(
        columns
    )

    with engine.connect() as connection:
        index = connection.exec_driver_sql(
            "SELECT sql FROM sqlite_master WHERE type='index' AND name='ix_installed_bundle_active'"
        ).scalar()
        assert index is not None and "WHERE active = 1" in str(index)
        assert connection.exec_driver_sql("PRAGMA foreign_key_check").all() == []

    insert(engine, "1.0.0", active=True)
    insert(engine, "1.1.0", active=False)
    with pytest.raises(IntegrityError):
        insert(engine, "1.2.0", active=True)
    engine.dispose()


def test_downgrade_removes_only_the_registry(tmp_path: Path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'platform.sqlite'}")
    config = config_for(tmp_path)
    upgrade(engine, config, HEAD_REVISION)
    insert(engine, "1.0.0", active=True)

    downgrade(engine, config, BASE_REVISION)

    with engine.connect() as connection:
        assert (
            connection.exec_driver_sql(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='installed_bundles'"
            ).scalar()
            is None
        )
        assert (
            connection.exec_driver_sql(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='executions'"
            ).scalar()
            == "executions"
        )
    engine.dispose()
