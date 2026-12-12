"""Migration 0028 removes the abandoned installed-bundle registry."""

from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine
from sqlalchemy.exc import IntegrityError

from batteryland.db.migrations.integrity import MIGRATIONS_DIRECTORY

BASE_REVISION = "0026_execution_receipts"
BUNDLE_REVISION = "0027_installed_bundles"
HEAD_REVISION = "0028_remove_installed_bundles"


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


def tables(engine) -> set[str]:
    with engine.connect() as connection:
        return {
            str(row[0])
            for row in connection.exec_driver_sql(
                "SELECT name FROM sqlite_master WHERE type='table'"
            )
        }


def custom_indexes(engine) -> dict[str, str]:
    with engine.connect() as connection:
        rows = connection.exec_driver_sql(
            "SELECT name, sql FROM sqlite_master "
            "WHERE type='index' AND tbl_name='installed_bundles'"
        ).all()
    return {
        str(name): str(sql) for name, sql in rows if not str(name).startswith("sqlite_autoindex")
    }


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


def test_upgrade_from_0026_to_head_drops_the_table_and_its_indexes(tmp_path: Path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'platform.sqlite'}")
    config = config_for(tmp_path)

    upgrade(engine, config, BASE_REVISION)
    assert "installed_bundles" not in tables(engine)

    upgrade(engine, config, BUNDLE_REVISION)
    insert(engine, "1.0.0", active=True)
    assert "installed_bundles" in tables(engine)
    assert set(custom_indexes(engine)) == {
        "ix_installed_bundle_active",
        "ix_installed_bundle_updated_at",
    }

    upgrade(engine, config, HEAD_REVISION)

    assert "installed_bundles" not in tables(engine)
    assert custom_indexes(engine) == {}
    assert "executions" in tables(engine)
    with engine.connect() as connection:
        assert connection.exec_driver_sql("PRAGMA foreign_key_check").all() == []
    engine.dispose()


def test_downgrade_recreates_the_registry_exactly_before_removing_it_again(
    tmp_path: Path,
) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'platform.sqlite'}")
    config = config_for(tmp_path)

    upgrade(engine, config, HEAD_REVISION)
    assert "installed_bundles" not in tables(engine)

    downgrade(engine, config, BUNDLE_REVISION)

    assert table_columns(engine) == {
        "id": ("VARCHAR(200)", False, 1),
        "version": ("VARCHAR(100)", False, 2),
        "manifest_sha256": ("VARCHAR(64)", False, 0),
        "source": ("VARCHAR", False, 0),
        "source_ref": ("VARCHAR", True, 0),
        "enabled": ("BOOLEAN", False, 0),
        "active": ("BOOLEAN", False, 0),
        "permissions": ("JSON", False, 0),
        "settings": ("JSON", False, 0),
        "host_api": ("VARCHAR", False, 0),
        "status": ("VARCHAR", False, 0),
        "last_error": ("VARCHAR", True, 0),
        "installed_at": ("VARCHAR", False, 0),
        "updated_at": ("VARCHAR", False, 0),
    }
    indexes = custom_indexes(engine)
    assert set(indexes) == {
        "ix_installed_bundle_active",
        "ix_installed_bundle_updated_at",
    }
    assert "WHERE active = 1" in indexes["ix_installed_bundle_active"]
    assert "UNIQUE" in indexes["ix_installed_bundle_active"].upper()

    insert(engine, "1.0.0", active=True)
    insert(engine, "1.1.0", active=False)
    with pytest.raises(IntegrityError):
        insert(engine, "1.2.0", active=True)

    downgrade(engine, config, BASE_REVISION)

    assert "installed_bundles" not in tables(engine)
    assert "executions" in tables(engine)
    engine.dispose()
