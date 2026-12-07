"""Migration 0025 corrects stored rows and replaces unusable indexes."""

from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine

from batteryland.db.migrations.integrity import MIGRATIONS_DIRECTORY
from batteryland.db.models import Base

BASE_REVISION = "0024_analysis_runs"
HEAD_REVISION = "0025_storage_hygiene"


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


def insert_fixture(engine, data_dir: Path) -> None:
    checkpoint = data_dir / "checkpoints" / "bundle-present" / "model.safetensors"
    checkpoint.parent.mkdir(parents=True)
    checkpoint.write_bytes(b"weights")
    with engine.begin() as connection:
        connection.exec_driver_sql(
            "INSERT INTO document_versions (id,kind,owner_id,version,sha256,storage_key,payload) "
            "VALUES ('doc-owner','experiment_draft','owner',1,'hash','key-owner','{}')"
        )
        connection.exec_driver_sql(
            "INSERT INTO document_versions (id,kind,owner_id,version,sha256,storage_key,payload) "
            "VALUES ('doc-orphan','experiment_draft','gone',1,'hash','key-orphan','{}')"
        )
        connection.exec_driver_sql(
            "INSERT INTO experiments (id,name,kind,state,revision,draft_document_id) "
            "VALUES ('owner','owned','train','draft',1,'doc-owner')"
        )
        connection.exec_driver_sql(
            "INSERT INTO experiment_queries "
            "(experiment_id,document_id,source_id,model_type,created_at) "
            "VALUES ('owner','doc-owner','demo','cpmlp','2026-01-01T00:00:00+00:00')"
        )
        connection.exec_driver_sql(
            "INSERT INTO artifacts "
            "(id,experiment_id,origin,kind,name,relative_key,sha256,size,availability,is_directory) "
            "VALUES ('present','owner','upload','checkpoint','model.safetensors',"
            "'bundle-present/model.safetensors','sha',6,'available',0)"
        )
        connection.exec_driver_sql(
            "INSERT INTO artifacts "
            "(id,experiment_id,origin,kind,name,relative_key,sha256,size,availability,is_directory) "
            "VALUES ('missing','owner','upload','checkpoint','model.safetensors',"
            "'bundle-missing/model.safetensors','sha',6,'available',0)"
        )
        connection.exec_driver_sql(
            "INSERT INTO metrics "
            "(id,experiment_id,record_type,source_document_id,source_artifact_id,generation,"
            "record_offset,epoch,stage,name,value,unit,granularity) "
            "VALUES ('final','owner','final','doc-owner','present',1,0,NULL,'train','mape',"
            "0.1,'ratio','window')"
        )
        connection.exec_driver_sql(
            "INSERT INTO metrics "
            "(id,experiment_id,record_type,source_document_id,source_artifact_id,generation,"
            "record_offset,epoch,stage,name,value,unit,granularity) "
            "VALUES ('epoch','owner','epoch','doc-owner','present',1,0,1,'train','mape',"
            "0.2,'ratio','window')"
        )
        # Rows in every table that receives a new index, so index creation is
        # exercised against non-empty input.
        connection.exec_driver_sql(
            "INSERT INTO data_sources (id,name,root_alias) VALUES ('source','demo','demo')"
        )
        connection.exec_driver_sql(
            "INSERT INTO batteries (id,source_id,file_name) VALUES ('battery','source','a.pkl')"
        )
        connection.exec_driver_sql(
            "INSERT INTO splits (id,name,head_document_id) VALUES ('split','split','doc-owner')"
        )
        connection.exec_driver_sql(
            "INSERT INTO executions "
            "(experiment_id,intent_id,queue_order,queued_at,requested_device) "
            "VALUES ('owner','intent',1,'2026-01-01T00:00:00+00:00','cpu')"
        )
        connection.exec_driver_sql(
            "INSERT INTO analysis_runs (id,kind,title,scheduler_job_id) "
            "VALUES ('run','battery_index','index','job-1')"
        )
        connection.exec_driver_sql(
            "INSERT INTO worker_nodes (id,last_seen_at,resources) "
            "VALUES ('node','2026-01-01T00:00:00+00:00','{}')"
        )
        connection.exec_driver_sql(
            "INSERT INTO resource_snapshots (id,created_at,node_id,resources) "
            "VALUES ('snapshot','2026-01-01T00:00:00+00:00','node','{}')"
        )
        connection.exec_driver_sql(
            "INSERT INTO battery_analysis_status (battery_id,content_sha256) "
            "VALUES ('battery','content')"
        )


def schema_indexes(engine) -> dict[str, str]:
    with engine.connect() as connection:
        return {
            str(name): str(sql)
            for name, sql in connection.exec_driver_sql(
                "SELECT name, sql FROM sqlite_master WHERE type = 'index'"
            )
        }


def test_upgrade_rewrites_only_existing_checkpoint_files_and_cleans_rows(tmp_path: Path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'platform.sqlite'}")
    config = config_for(tmp_path)
    upgrade(engine, config, BASE_REVISION)
    insert_fixture(engine, tmp_path)
    upgrade(engine, config, HEAD_REVISION)

    with engine.connect() as connection:
        artifacts = dict(connection.exec_driver_sql("SELECT id, relative_key FROM artifacts").all())
        assert artifacts == {
            "present": "checkpoints/bundle-present/model.safetensors",
            # The file does not exist, so the row keeps the key it had.
            "missing": "bundle-missing/model.safetensors",
        }
        assert (
            connection.exec_driver_sql(
                "SELECT count(*) FROM metrics WHERE record_type = 'final'"
            ).scalar()
            == 0
        )
        assert connection.exec_driver_sql("SELECT count(*) FROM metrics").scalar() == 1
        documents = {
            row[0] for row in connection.exec_driver_sql("SELECT id FROM document_versions")
        }
        assert documents == {"doc-owner"}
        assert connection.exec_driver_sql("PRAGMA foreign_key_check").all() == []

    indexes = schema_indexes(engine)
    assert "ix_validated_input_head" not in indexes
    assert "lower(source_id)" in indexes["ix_experiment_query_source_id"]
    assert "lower(source_domain)" in indexes["ix_experiment_domains"]
    assert "lower(target_domain)" in indexes["ix_experiment_domains"]
    assert "archived_at IS NULL" in indexes["ix_analysis_run_live_kind_created"]
    assert "cleared_at IS NULL" in indexes["ix_execution_waiting_queue"]
    for name in (
        "ix_analysis_run_scheduler_job",
        "ix_battery_file_name",
        "ix_battery_created",
        "ix_split_created",
        "ix_battery_analysis_status_content",
        "ix_resource_snapshot_created_at",
    ):
        assert name in indexes

    # Every declared ORM index must exist in the migrated schema.  This test
    # stops at 0025, so skip tables that a later additive migration introduces.
    with engine.connect() as connection:
        tables = {
            str(row[0])
            for row in connection.exec_driver_sql(
                "SELECT name FROM sqlite_master WHERE type='table'"
            )
        }
    declared = set()
    for table in Base.metadata.tables.values():
        if table.name not in tables:
            continue
        declared.update(index.name for index in table.indexes)
    assert declared <= set(indexes)


def test_downgrade_restores_indexes_and_keeps_the_data_corrections(tmp_path: Path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'platform.sqlite'}")
    config = config_for(tmp_path)
    upgrade(engine, config, BASE_REVISION)
    insert_fixture(engine, tmp_path)
    upgrade(engine, config, HEAD_REVISION)

    downgrade(engine, config, BASE_REVISION)
    downgraded = schema_indexes(engine)
    assert "ix_validated_input_head" in downgraded
    assert "lower(source_id)" not in downgraded["ix_experiment_query_source_id"]
    for name in (
        "ix_analysis_run_scheduler_job",
        "ix_analysis_run_live_kind_created",
        "ix_battery_file_name",
        "ix_battery_created",
        "ix_execution_waiting_queue",
        "ix_split_created",
        "ix_battery_analysis_status_content",
        "ix_resource_snapshot_created_at",
    ):
        assert name not in downgraded

    with engine.connect() as connection:
        assert (
            connection.exec_driver_sql(
                "SELECT count(*) FROM metrics WHERE record_type = 'final'"
            ).scalar()
            == 0
        )
        assert (
            connection.exec_driver_sql(
                "SELECT count(*) FROM document_versions WHERE id = 'doc-orphan'"
            ).scalar()
            == 0
        )
        assert (
            connection.exec_driver_sql(
                "SELECT relative_key FROM artifacts WHERE id = 'present'"
            ).scalar()
            == "checkpoints/bundle-present/model.safetensors"
        )

    upgrade(engine, config, HEAD_REVISION)
    with engine.connect() as connection:
        assert connection.exec_driver_sql("SELECT count(*) FROM metrics").scalar() == 1
        assert connection.exec_driver_sql("SELECT count(*) FROM document_versions").scalar() == 1
        assert connection.exec_driver_sql("PRAGMA integrity_check").scalar() == "ok"
        assert connection.exec_driver_sql("PRAGMA foreign_key_check").all() == []
