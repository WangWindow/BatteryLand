"""The storage registry and read-only report against a small managed data directory."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest
import yaml
from typer.testing import CliRunner

from batteryland.common.storage import experiment_directory
from batteryland.config import Settings
from batteryland.db.database import Database
from batteryland.doctor import WARNING, _storage_check
from batteryland.experiments.artifacts.export.service import _safe_name, export_digest
from batteryland.experiments.checkpoints.files import CheckpointFiles
from batteryland.experiments.training.materializer import ExecutionMaterializer
from batteryland.experiments.training.workspaces import workspaces_root
from batteryland.main import app
from batteryland.storage.report import build_report, read_database
from batteryland.storage.roots import ROOTS, StorageRoots


def add_experiment(units, identity: str) -> str:
    with units() as unit:
        document = unit.documents.publish(
            "experiment_draft",
            identity,
            1,
            {"native_config": {}, "bindings": {}},
        )
        unit.experiments.add(
            identity,
            {"name": identity, "kind": "train"},
            document.id,
            {
                "split_document_id": None,
                "federated_split_id": None,
                "source_split_document_id": None,
                "target_split_document_id": None,
                "checkpoint_id": None,
            },
            {
                "source_id": None,
                "split_id": None,
                "model_type": None,
                "task_type": None,
                "requested_device": None,
                "source_domain": None,
                "target_domain": None,
            },
        )
        return document.id


def build_fixture(data_dir: Path) -> None:
    """Create rows through the repositories and files through the normal layout."""
    database = Database(data_dir / "platform.sqlite")
    database.initialize()
    try:
        units = database.unit_of_work
        snapshot = add_experiment(units, "exp-1")
        add_experiment(units, "row-without-directory")
        with units() as unit:
            unit.artifacts.add(
                {
                    "experiment_id": "exp-1",
                    "component_id": None,
                    "origin": "run",
                    "kind": "checkpoint",
                    "name": "best.pt",
                    "relative_key": "experiments/exp-1/runs/run-1/best.pt",
                    "sha256": "a" * 64,
                    "size": 4,
                    "availability": "available",
                    "is_directory": False,
                }
            )
            unit.checkpoints.add(
                {
                    "id": "bundle-without-directory",
                    "name": "orphan row",
                    "origin": "upload",
                    "relative_key": "checkpoints/bundle-without-directory",
                },
                [],
            )
            unit.checkpoints.add(
                {
                    "id": "bundle-1",
                    "name": "kept bundle",
                    "origin": "upload",
                    "relative_key": "checkpoints/bundle-1",
                },
                [
                    {
                        "role": "weights",
                        "name": "model.safetensors",
                        "relative_key": "bundle-1/model.safetensors",
                        "sha256": "b" * 64,
                        "size": 5,
                    },
                    {
                        "role": "label_scaler",
                        "name": "label_scaler.json",
                        "relative_key": "bundle-1/label_scaler.json",
                        "sha256": "e" * 64,
                        "size": 5,
                    },
                ],
            )
            unit.experiments.enqueue("exp-1", 1, snapshot, "cpu", "intent-1")
            unit.experiments.update_execution(
                "exp-1", {"prepared": {"workspace": str(data_dir / "workspaces" / "fp-1")}}
            )
            unit.validated_inputs.add(
                "exp-1",
                1,
                {
                    "config_text": "",
                    "split_text": "",
                    "split_id": None,
                    "split_version": None,
                    "federated_split_id": None,
                    "config_sha256": "c" * 64,
                    "split_sha256": "d" * 64,
                    "config": {},
                    "split": {"dataset": "demo", "train": [], "val": [], "test": []},
                    "receipt": {},
                    "provider_commit": "rev-a",
                    "checkpoint_bundle_id": None,
                },
            )
            document = unit.documents.publish("report", "exp-1", 1, {"value": 1})
        with database.engine.begin() as connection:
            connection.exec_driver_sql(
                "UPDATE document_versions SET storage_key = 'documents/missing.json' WHERE id = ?",
                (document.id,),
            )
    finally:
        database.engine.dispose()

    (data_dir / "experiments" / "exp-1" / "inputs").mkdir(parents=True)
    (data_dir / "experiments" / "exp-1" / "inputs" / "config.yaml").write_text("seed: 1\n")
    (data_dir / "experiments" / "orphan-directory").mkdir()
    (data_dir / "experiments" / "orphan-directory" / "old.txt").write_text("old")
    (data_dir / "checkpoints" / "bundle-1").mkdir(parents=True)
    (data_dir / "checkpoints" / "bundle-1" / "model.safetensors").write_bytes(b"12345")
    (data_dir / "checkpoints" / "orphan-directory").mkdir()
    (data_dir / "checkpoints" / "orphan-directory" / "weights.bin").write_bytes(b"1")
    (data_dir / "uploads" / "u1").mkdir(parents=True)
    (data_dir / "uploads" / "u1" / "upload.bin").write_bytes(b"1234567")
    (data_dir / "logs").mkdir()
    (data_dir / "logs" / "backend.log").write_text("log")
    (data_dir / "cache" / "empty").mkdir(parents=True)
    (data_dir / "legacy" / "old").mkdir(parents=True)
    (data_dir / "legacy" / "old" / "data.bin").write_bytes(b"12")
    (data_dir / "legacy.txt").write_text("unknown")
    (data_dir / "exports").mkdir()
    (data_dir / "exports" / "archive.zip").write_bytes(b"zip")
    (data_dir / "backups").mkdir()
    (data_dir / "backups" / "platform-20260101T000000.000000Z-pre-0024.sqlite").write_bytes(
        b"backup"
    )
    (data_dir / "workspaces" / "fp-1" / "data").mkdir(parents=True)
    (data_dir / "workspaces" / "fp-1" / ".batteryland-workspace.json").write_text("{}")
    (data_dir / "workspaces" / "fp-1" / "data" / "missing.pkl").symlink_to(
        data_dir / "does-not-exist.pkl"
    )
    (data_dir / "workspaces" / "fp-2").mkdir(parents=True)
    (data_dir / "workspaces" / "fp-2" / ".batteryland-workspace.json").write_text("{}")
    (data_dir / "training" / "plugins" / "rev-a").mkdir(parents=True)
    (data_dir / "training" / "plugins" / ".batteryland-active-runtime").write_text("rev-a\n")
    (data_dir / "training" / "plugins" / "rev-b").mkdir()


@pytest.fixture
def report_fixture(tmp_path: Path) -> Path:
    data_dir = tmp_path / "var"
    build_fixture(data_dir)
    return data_dir


def _record(report, kind: str, subject: str):
    return next(
        record for record in report.records if record.kind == kind and record.subject == subject
    )


def test_registry_is_complete_and_paths_are_unique(tmp_path: Path) -> None:
    keys = [root.key for root in ROOTS]
    names = [root.name for root in ROOTS]
    assert len(set(keys)) == len(keys)
    assert len(set(names)) == len(names)
    assert "bundles" in names
    assert "platform.sqlite" in keys
    assert "domain-shift/features" in keys
    assert "training/plugins" in keys
    for root in ROOTS:
        assert root.path(tmp_path) == tmp_path.joinpath(*root.key.split("/"))


def test_registry_helpers_match_the_existing_computations(tmp_path: Path) -> None:
    data_dir = tmp_path / "var"
    roots = StorageRoots(data_dir)
    identity = "exp-1"
    assert roots.experiment(identity) == experiment_directory(data_dir / "experiments", identity)

    materializer = ExecutionMaterializer(roots.experiments, storage_root=data_dir)
    materialized = materializer.materialize(
        identity,
        "intent-1",
        {"native_config": {"mate": {"device": "cpu"}}, "resources": {}},
    )
    assert roots.inputs(identity) == Path(materialized["config_path"]).parent
    config = yaml.safe_load((roots.inputs(identity) / "config.yaml").read_text())
    assert roots.run(identity, "run_1").parent == Path(config["mate"]["experiment_root"])

    assert roots.checkpoint("bundle") == CheckpointFiles(data_dir / "checkpoints").directory(
        "bundle"
    )
    assert roots.workspace("fingerprint") == workspaces_root(data_dir) / "fingerprint"

    source = {
        "config_sha256": "a",
        "split_sha256": "b",
        "weights_sha256": "c",
        "scaler_sha256": "d",
        "life_class_scaler_sha256": "e",
    }
    digest = export_digest(source)
    assert roots.export_archive("My Model", "fp32", digest) == (
        data_dir / "exports" / f"{_safe_name('My Model')}-fp32-{digest}.zip"
    )


def test_report_measures_roots_and_finds_drift(report_fixture: Path) -> None:
    report = build_report(report_fixture)

    uploads = _record(report, "root", "uploads")
    assert uploads.file_count == 1
    assert uploads.size_bytes == 7
    logs = _record(report, "root", "logs")
    assert logs.file_count == 1
    experiments = _record(report, "root", "experiments")
    assert experiments.file_count >= 2

    assert _record(report, "artifact_missing", "experiments/exp-1/runs/run-1/best.pt")
    assert _record(report, "checkpoint_file_missing", "bundle-1/label_scaler.json")
    assert _record(report, "experiment_directory_orphan", "orphan-directory")
    assert _record(report, "experiment_row_orphan", "row-without-directory")
    assert _record(report, "checkpoint_directory_orphan", "orphan-directory")
    assert _record(report, "checkpoint_row_orphan", "bundle-without-directory")
    assert _record(report, "document_file_missing", "documents/missing.json")
    assert _record(report, "empty_directory", "cache/empty")
    assert _record(report, "dangling_symlink", "workspaces/fp-1/data/missing.pkl")
    assert _record(report, "unknown_directory", "legacy")
    assert _record(report, "unknown_file", "legacy.txt")
    assert _record(report, "database_backup", "platform-20260101T000000.000000Z-pre-0024.sqlite")
    assert _record(report, "cache_age", "exports")

    workspace = _record(report, "shared_workspace", "workspaces")
    assert workspace.data["count"] == 2
    assert workspace.data["referenced"] == 1
    assert workspace.data["unreferenced"] == 1
    assert _record(report, "workspace_unreferenced", "fp-2")

    revision = _record(report, "runtime_revision", "rev-a")
    assert revision.data == {"active": True, "referenced": True}
    assert _record(report, "runtime_revision", "rev-b").data == {
        "active": False,
        "referenced": False,
    }
    assert report.warning_counts()["artifact_missing"] == 1
    assert report.summary()["warnings"] >= 7


def test_report_opens_the_database_read_only(report_fixture: Path) -> None:
    database = report_fixture / "platform.sqlite"
    before = sorted(path.relative_to(report_fixture) for path in report_fixture.rglob("*"))
    build_report(report_fixture)
    after = sorted(path.relative_to(report_fixture) for path in report_fixture.rglob("*"))
    assert after == before

    with read_database(database) as connection:
        assert connection.execute("SELECT COUNT(*) FROM experiments").fetchone()[0] >= 2
        with pytest.raises(sqlite3.OperationalError):
            connection.execute("DELETE FROM experiments")


def test_cli_prints_a_chinese_table_and_typed_json(report_fixture: Path) -> None:
    runner = CliRunner()
    text = runner.invoke(app, ["storage", "report", "--data-dir", str(report_fixture)])
    assert text.exit_code == 0, text.output + text.stderr
    assert "存储报告" in text.output
    assert "根目录" in text.output
    assert "uploads" in text.output
    assert "产物文件缺失" in text.output
    assert "总计：" in text.output

    payload = runner.invoke(app, ["storage", "report", "--data-dir", str(report_fixture), "--json"])
    assert payload.exit_code == 0, payload.output + payload.stderr
    parsed = json.loads(payload.output)
    assert parsed["data_dir"] == str(report_fixture.resolve())
    assert parsed["summary"]["warnings"] >= 7
    records = parsed["records"]
    assert any(record["kind"] == "artifact_missing" for record in records)
    assert all(record["severity"] in {"ok", "info", "warning"} for record in records)


def test_doctor_storage_line_counts_warnings_by_kind(report_fixture: Path) -> None:
    check = _storage_check(Settings(data_dir=report_fixture))
    assert check.name == "storage"
    assert check.status == WARNING
    assert "warning(s)" in check.detail
    assert "artifact_missing 1" in check.detail
