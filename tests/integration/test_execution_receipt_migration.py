"""Migration 0026 adds the nullable prepare receipt to execution rows."""

from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine

from batteryland.db.migrations.integrity import MIGRATIONS_DIRECTORY
from batteryland.db.models import Base

BASE_REVISION = "0025_storage_hygiene"
HEAD_REVISION = "0026_execution_receipts"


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


def columns(engine) -> dict[str, tuple[str, bool]]:
    with engine.connect() as connection:
        rows = connection.exec_driver_sql("PRAGMA table_info(executions)").all()
    return {str(name): (str(kind), not bool(notnull)) for _, name, kind, notnull, _, _ in rows}


def insert_execution(engine) -> None:
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "INSERT INTO document_versions (id,kind,owner_id,version,sha256,storage_key,payload) "
            "VALUES ('document','experiment_draft','experiment',1,'hash','key','{}')"
        )
        connection.exec_driver_sql(
            "INSERT INTO experiments (id,name,kind,state,revision,draft_document_id) "
            "VALUES ('experiment','existing','train','running',1,'document')"
        )
        connection.exec_driver_sql(
            "INSERT INTO executions "
            "(experiment_id,intent_id,queue_order,queued_at,requested_device,receipt) "
            "VALUES ('experiment','intent',1,'2026-01-01T00:00:00+00:00','cpu',"
            '\'{"experiment_id":"experiment","intent_id":"intent",'
            '"directory_ref":"experiments/experiment/runs/experiment"}\')'
        )


def test_upgrade_adds_a_nullable_prepare_receipt_without_touching_existing_rows(
    tmp_path: Path,
) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'platform.sqlite'}")
    config = config_for(tmp_path)
    upgrade(engine, config, BASE_REVISION)
    insert_execution(engine)
    assert "prepare_receipt" not in columns(engine)

    upgrade(engine, config, HEAD_REVISION)

    assert columns(engine)["prepare_receipt"] == ("JSON", True)
    assert "prepare_receipt" in Base.metadata.tables["executions"].columns
    with engine.connect() as connection:
        assert (
            connection.exec_driver_sql(
                "SELECT prepare_receipt FROM executions WHERE experiment_id = 'experiment'"
            ).scalar()
            is None
        )
        assert connection.exec_driver_sql("PRAGMA foreign_key_check").all() == []

    prepared = '{"experiment_id":"experiment","intent_id":"intent","config_sha256":"abc"}'
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "UPDATE executions SET prepare_receipt = ? WHERE experiment_id = 'experiment'",
            (prepared,),
        )
    with engine.connect() as connection:
        stored = connection.exec_driver_sql(
            "SELECT prepare_receipt FROM executions WHERE experiment_id = 'experiment'"
        ).scalar()
        receipt = connection.exec_driver_sql(
            "SELECT receipt FROM executions WHERE experiment_id = 'experiment'"
        ).scalar()
    assert '"config_sha256"' in stored
    assert '"directory_ref"' in receipt


def test_downgrade_removes_only_the_new_column(tmp_path: Path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'platform.sqlite'}")
    config = config_for(tmp_path)
    upgrade(engine, config, BASE_REVISION)
    insert_execution(engine)
    upgrade(engine, config, HEAD_REVISION)
    with engine.begin() as connection:
        connection.exec_driver_sql(
            'UPDATE executions SET prepare_receipt = \'{"intent_id":"intent"}\''
        )

    downgrade(engine, config, BASE_REVISION)

    assert "prepare_receipt" not in columns(engine)
    with engine.connect() as connection:
        receipt = connection.exec_driver_sql(
            "SELECT receipt FROM executions WHERE experiment_id = 'experiment'"
        ).scalar()
    assert '"directory_ref"' in receipt
    engine.dispose()
