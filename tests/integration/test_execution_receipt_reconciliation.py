"""Execution receipts follow the database; the files stay the write-ahead journal."""

from __future__ import annotations

import hashlib
import json
import logging
import shutil
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
import yaml
from fastapi.testclient import TestClient

from batteryland.api.app import create_app
from batteryland.config import Settings
from batteryland.db.models import ExecutionRow
from batteryland.experiments.training.runs import StartCommand
from batteryland.scheduler.contract import JobEvent
from tests.support import register_split

COMPONENTS = [
    {
        "scope": "datafactory",
        "type": "batterylifedatasetfactory",
        "source_hash": "execution-receipt-test",
    }
]

CONFIG = """mate:
  seed: 7
  device: auto
  experiment: receipts
datafactory:
  type: BatteryLifeDatasetFactory
  params:
    dataset: demo
"""


@pytest.fixture(autouse=True)
def unfreeze_temporary_workspaces(tmp_path: Path):
    yield
    for path in sorted(tmp_path.rglob("*"), reverse=True):
        if path.is_dir() and not path.is_symlink():
            path.chmod(0o755)


def register(settings: Settings) -> dict[str, Any]:
    return register_split(
        settings,
        "demo",
        ("a.pkl", "b.pkl", "c.pkl"),
        {"train": ("a.pkl",), "val": ("b.pkl",), "test": ("c.pkl",)},
        root_alias="demo",
    )


def submit(client: TestClient, split: dict[str, Any], name: str) -> tuple[str, dict[str, Any]]:
    validated = client.post(
        "/api/v1/training/validation",
        json={
            "config_text": CONFIG,
            "split_id": split["id"],
            "split_version": split["version"],
        },
    )
    assert validated.status_code == 200, validated.text
    data = validated.json()["data"]
    created = client.post(
        "/api/v1/validated-experiments",
        json={
            "name": name,
            "config_text": CONFIG,
            "split_text": data["split_text"],
            "split_id": split["id"],
            "split_version": split["version"],
            "receipt": data["receipt"],
        },
    )
    assert created.status_code == 201, created.text
    identity = created.json()["data"]["id"]
    assert client.post(f"/api/v1/validated-experiments/{identity}/submit").status_code == 202
    return identity, data


def patch_provider(monkeypatch, container, experiment_root: Path) -> None:
    """Replace prepare's control process and the spawn/observe boundary."""

    provider = container.provider
    monkeypatch.setattr(provider, "components", lambda scope=None: COMPONENTS)
    monkeypatch.setattr(
        provider, "validate_structure", lambda config: {"valid": True, "components": COMPONENTS}
    )

    def control(
        operation: str, arguments: dict[str, Any], *, verify: bool = True
    ) -> dict[str, Any]:
        assert operation == "prepare"
        directory = (experiment_root / arguments["experiment_id"] / "runs" / "fake-run").resolve()
        directory.mkdir(parents=True, exist_ok=True)
        config = yaml.safe_load(Path(str(arguments["config_path"])).read_text(encoding="utf-8"))
        (directory / "config.yaml").write_text(
            yaml.safe_dump(config, allow_unicode=True, sort_keys=False), encoding="utf-8"
        )
        return {
            "experiment_id": arguments["experiment_id"],
            "directory": str(directory),
            "config_sha256": hashlib.sha256((directory / "config.yaml").read_bytes()).hexdigest(),
            "runtime": {"test": "true"},
        }

    def spawn(prepared: dict[str, Any]) -> dict[str, Any]:
        return {
            "experiment_id": prepared["experiment_id"],
            "intent_id": prepared["intent_id"],
            "pid": 4242,
            "pgid": 4242,
            "start_ticks": 1,
            "uid": 1000,
            "boot_id": "test-boot",
            "directory": prepared["directory"],
            "directory_ref": prepared["directory_ref"],
            "started_at": "2026-12-08T00:00:00+00:00",
            "input_manifest_sha256": prepared["input_manifest_sha256"],
            "provider_config_sha256": prepared["provider_config_sha256"],
            "provider_commit": prepared["provider_commit"],
            "requested_device": prepared["requested_device"],
            "runtime": prepared["runtime"],
            "workspace": prepared.get("workspace"),
            "data_source_root": prepared.get("data_source_root"),
            "xq_raw_root": prepared.get("xq_raw_root"),
            "checkpoint": prepared.get("checkpoint"),
        }

    monkeypatch.setattr(provider, "_control", control)
    monkeypatch.setattr(provider, "spawn", spawn)
    monkeypatch.setattr(
        provider,
        "observe",
        lambda receipt: {
            "alive": False,
            "identity_matches": True,
            "exit_code": 0,
            "provider_status": "completed",
            "observed_at": "2026-12-08T00:00:00+00:00",
        },
    )


def mark_starting(client: TestClient, identity: str) -> None:
    """Move the row to the scheduler's post-claim state without applying events."""
    container = client.app.state.container
    with container.database.unit_of_work() as unit:
        assert unit.experiments.transition(identity, {"queued"}, "starting", {})
        unit.session.flush()


def start_without_event(
    client: TestClient, identity: str, validated: dict[str, Any]
) -> dict[str, Any]:
    """Spawn through the service but stop before the scheduler applies ``started``."""
    container = client.app.state.container
    with container.database.unit_of_work() as unit:
        execution = unit.session.get(ExecutionRow, identity)
        assert execution is not None
        intent_id = str(execution.intent_id)
    return container.training_runs.start(
        StartCommand(
            experiment_id=identity,
            intent_id=intent_id,
            resolved_device="cuda:0",
            config_text=CONFIG,
            split_text=validated["split_text"],
            split_id=validated["split_id"],
            split_version=validated["split_version"],
            receipt=validated["receipt"],
        )
    )


def test_the_started_event_stores_both_receipts_and_status_reads_them_after_files_vanish(
    settings: Settings, monkeypatch
) -> None:
    configured = replace(
        settings,
        validation_secret="execution-receipt-test",
        training_python=settings.data_dir / "missing-training-python",
        auto_index_catalog=False,
    )
    registered = register(configured)
    experiment_root = configured.data_dir / "experiments"

    with TestClient(create_app(configured)) as client:
        container = client.app.state.container
        patch_provider(monkeypatch, container, experiment_root)
        identity, validated = submit(client, registered["split"], "receipts")
        process = start_without_event(client, identity, validated)

        with container.database.unit_of_work() as unit:
            row = unit.session.get(ExecutionRow, identity)
            assert row is not None
            assert row.receipt is None
            assert row.prepare_receipt is None
            prepare = container.training_runs.prepare_receipt(identity)
            assert prepare is not None
            assert (experiment_root / identity / "inputs" / "prepare-receipt.json").is_file()
            assert (experiment_root / identity / "inputs" / "process-receipt.json").is_file()

            assert unit.experiments.transition(identity, {"queued"}, "starting", {})
            row.claim_token = "test-claim"
            unit.session.flush()

        job = container.scheduler.store.job(identity)
        assert job.state == "starting"
        updated = container.scheduler.store.apply_event(
            job,
            JobEvent("started", {"receipt": process, "prepare_receipt": prepare}),
        )
        assert updated.state == "running"

        with container.database.unit_of_work() as unit:
            row = unit.session.get(ExecutionRow, identity)
            assert row is not None
            assert row.receipt == process
            assert row.prepare_receipt == prepare
            assert row.prepared == {"directory_ref": process["directory_ref"]}

        shutil.rmtree(experiment_root / identity)
        status = container.training_runs.status(identity)
        assert status["receipt"] == process
        assert container.training_runs.prepare_receipt(identity) == prepare
        assert container.training_runs.outputs(identity)["artifacts"] == []


def test_startup_reconciles_a_crash_between_spawn_and_started_and_reports_it(
    settings: Settings, monkeypatch, caplog
) -> None:
    configured = replace(
        settings,
        validation_secret="execution-receipt-test",
        training_python=settings.data_dir / "missing-training-python",
        auto_index_catalog=False,
    )
    registered = register(configured)
    experiment_root = configured.data_dir / "experiments"

    with TestClient(create_app(configured)) as client:
        container = client.app.state.container
        patch_provider(monkeypatch, container, experiment_root)
        identity, validated = submit(client, registered["split"], "crash")
        process = start_without_event(client, identity, validated)
        mark_starting(client, identity)
        prepare = container.training_runs.prepare_receipt(identity)
        assert prepare is not None
        with container.database.unit_of_work() as unit:
            row = unit.session.get(ExecutionRow, identity)
            assert row is not None and row.receipt is None and row.prepare_receipt is None

    with caplog.at_level(logging.INFO, logger="batteryland.logging_setup"):
        with TestClient(create_app(configured)) as client:
            container = client.app.state.container
            reconciled = container.receipt_reconciliation
            assert reconciled is not None
            assert reconciled.executions == (identity,)
            assert reconciled.prepare_receipts == 1
            assert reconciled.process_receipts == 1
            assert identity in reconciled.summary()
            with container.database.unit_of_work() as unit:
                row = unit.session.get(ExecutionRow, identity)
                assert row is not None
                assert row.receipt == process
                assert row.prepare_receipt == prepare

            shutil.rmtree(experiment_root / identity)
            assert container.training_runs.status(identity)["receipt"] == process
            assert container.training_runs.prepare_receipt(identity) == prepare

    assert "execution receipts:" in caplog.text
    assert "1 prepare and 1 process receipt(s)" in caplog.text
    assert identity in caplog.text

    # The startup summary is attached to the facts block through the database.
    assert "1 execution(s)" in (container.database.receipt_reconciliation or "")


def test_inconsistent_file_receipts_are_not_copied_into_the_row(
    settings: Settings, monkeypatch
) -> None:
    configured = replace(
        settings,
        validation_secret="execution-receipt-test",
        training_python=settings.data_dir / "missing-training-python",
        auto_index_catalog=False,
    )
    registered = register(configured)
    experiment_root = configured.data_dir / "experiments"

    with TestClient(create_app(configured)) as client:
        container = client.app.state.container
        patch_provider(monkeypatch, container, experiment_root)
        identity, validated = submit(client, registered["split"], "tampered")
        start_without_event(client, identity, validated)
        mark_starting(client, identity)
        receipt_path = experiment_root / identity / "inputs" / "process-receipt.json"
        receipt = json.loads(receipt_path.read_text())
        receipt["provider_config_sha256"] = "0" * 64
        receipt_path.write_text(json.dumps(receipt), encoding="utf-8")

    with TestClient(create_app(configured)) as client:
        container = client.app.state.container
        reconciled = container.receipt_reconciliation
        assert reconciled is not None
        assert reconciled.executions == ()
        assert reconciled.skipped == (identity,)
        with container.database.unit_of_work() as unit:
            row = unit.session.get(ExecutionRow, identity)
            assert row is not None
            assert row.receipt is None
        assert "inconsistent file receipt" in reconciled.summary()
