"""Platform-side federated experiment rules: descriptor, settings, plan, receipt."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest
import yaml

from batteryland.app.config import Settings
from batteryland.common.errors import DomainError
from batteryland.experiments.document.receipt import issue_receipt, verify_receipt
from batteryland.experiments.training import federated as federated_rules
from batteryland.experiments.training.runs import TrainingRunService
from batteryland.providers.deeplatform import operations
from batteryland.providers.deeplatform.execution.coordinator import ExecutionCoordinator
from batteryland.providers.deeplatform.federated.support import federated_support

COMMIT = "federated-test-commit"
SETTINGS = {
    "expected_clients": 2,
    "rounds": 2,
    "local_epochs": 1,
    "strategy": {"name": "fedavg", "parameters": {}},
}


class _TaskGateway:
    def tasks(self) -> list[dict[str, object]]:
        return []

    def task_descriptor(self, task_type: str):
        raise AssertionError("not used")

    def federated_support(self):
        return federated_support()


def config(settings: dict | None = None, *, task: object = None, extra=None) -> dict:
    return {
        "task": task if task is not None else {"type": "BatteryLifeFederated"},
        "batteryland": {"name": "federated", "federated": settings or SETTINGS},
        **(extra or {}),
    }


def checked(
    config_value: dict, envelope: dict | None = None
) -> federated_rules.FederatedValidation:
    return federated_rules.validate(
        config_value,
        config_value.get("batteryland") if envelope is None else envelope,
        federated_support(),
        "federated",
    )


def test_task_descriptor_exposes_strategies_and_the_empty_task_parameter_schema(
    tmp_path: Path,
) -> None:
    service = TrainingRunService(Settings(data_dir=tmp_path / "state"), _TaskGateway(), None)

    [descriptor] = service.tasks()

    assert descriptor["type"] == "BatteryLifeFederated"
    assert descriptor["kind"] == "federated"
    assert descriptor["schema"]["type"] == "object"
    assert descriptor["schema"]["properties"] == {}
    assert descriptor["schema"]["additionalProperties"] is False
    assert "required" not in descriptor["schema"]
    assert {item["name"] for item in descriptor["federated"]["strategies"]} == {
        "fedavg",
        "fedprox",
        "fedopt",
        "scaffold",
    }


def test_envelope_schema_declares_the_room_settings() -> None:
    service = TrainingRunService.__new__(TrainingRunService)
    service.gateway = _TaskGateway()

    [descriptor] = service.tasks()
    properties = descriptor["envelope"]["properties"]

    assert set(properties) == {"name", "split", "federated", "checkpoint"}
    federated = properties["federated"]
    assert federated["title"] == "服务端房间设置"
    assert federated["required"] == ["expected_clients", "rounds", "local_epochs", "strategy"]
    assert federated["properties"]["expected_clients"]["minimum"] == 2
    assert federated["properties"]["rounds"]["minimum"] == 1
    assert federated["properties"]["local_epochs"]["minimum"] == 1
    assert federated["properties"]["strategy"]["required"] == ["name"]
    assert federated["properties"]["strategy"]["additionalProperties"] is False


def test_valid_room_settings_are_normalised() -> None:
    result = checked(config())

    assert result.supported is True
    assert result.settings is not None
    assert result.settings.as_record() == SETTINGS


def test_strategy_name_is_casefolded() -> None:
    result = checked(config(SETTINGS | {"strategy": {"name": "FedAvg"}}))

    assert result.supported is True
    assert result.settings is not None
    assert result.settings.strategy == "fedavg"


def test_federated_settings_are_rejected_on_an_ordinary_task() -> None:
    result = federated_rules.validate(
        {"task": {"type": "BatteryLifeRun"}, "batteryland": {"name": "x", "federated": SETTINGS}},
        {"name": "x", "federated": SETTINGS},
        federated_support(),
        "train",
    )

    assert [item.code for item in result.limitations] == ["federated_settings_unexpected"]
    assert result.settings is None


def test_federated_task_requires_the_room_settings() -> None:
    result = checked(config(), envelope={"name": "federated"})

    assert federated_rules.SETTINGS_MISSING in {item.code for item in result.limitations}


def test_federated_task_forbids_a_split() -> None:
    value = config(
        extra={
            "batteryland": {
                "name": "federated",
                "split": {"id": "split-1", "version": 1},
                "federated": SETTINGS,
            }
        }
    )

    result = checked(value)

    assert federated_rules.SPLIT_NOT_ALLOWED in {item.code for item in result.limitations}


def test_federated_task_rejects_non_empty_task_parameters() -> None:
    value = config(task={"type": "BatteryLifeFederated", "params": {"rounds": 2}})

    result = checked(value)

    assert federated_rules.PARAMETERS_INVALID in {item.code for item in result.limitations}


def test_an_empty_task_parameters_object_is_allowed() -> None:
    value = config(task={"type": "BatteryLifeFederated", "params": {}})

    assert checked(value).supported is True


@pytest.mark.parametrize(
    ("settings", "code"),
    [
        ("not-an-object", federated_rules.PARAMETERS_INVALID),
        (SETTINGS | {"clients": 2}, federated_rules.PARAMETERS_INVALID),
        (SETTINGS | {"expected_clients": 1}, federated_rules.EXPECTED_CLIENTS_INVALID),
        (SETTINGS | {"expected_clients": True}, federated_rules.EXPECTED_CLIENTS_INVALID),
        (SETTINGS | {"expected_clients": "2"}, federated_rules.EXPECTED_CLIENTS_INVALID),
        (SETTINGS | {"rounds": 0}, federated_rules.ROUNDS_INVALID),
        (SETTINGS | {"rounds": True}, federated_rules.ROUNDS_INVALID),
        (SETTINGS | {"local_epochs": 0}, federated_rules.LOCAL_EPOCHS_INVALID),
        (SETTINGS | {"local_epochs": 1.5}, federated_rules.LOCAL_EPOCHS_INVALID),
    ],
)
def test_room_settings_bounds(settings: object, code: str) -> None:
    result = checked(config(settings))  # type: ignore[arg-type]

    assert code in {item.code for item in result.limitations}
    assert result.settings is None


@pytest.mark.parametrize(
    ("strategy", "code"),
    [
        ({"name": "mystery"}, federated_rules.STRATEGY_UNKNOWN),
        ({}, federated_rules.STRATEGY_UNKNOWN),
        ("fedavg", federated_rules.STRATEGY_UNKNOWN),
        ({"name": "fedavg", "extra": 1}, federated_rules.PARAMETERS_INVALID),
        ({"name": "fedavg", "parameters": []}, federated_rules.STRATEGY_PARAMETERS_INVALID),
        (
            {"name": "fedprox", "parameters": {"mu": -1}},
            federated_rules.STRATEGY_PARAMETERS_INVALID,
        ),
        (
            {"name": "fedprox", "parameters": {"unknown": 1}},
            federated_rules.STRATEGY_PARAMETERS_INVALID,
        ),
    ],
)
def test_strategy_selection_and_parameters(strategy: object, code: str) -> None:
    result = checked(config(SETTINGS | {"strategy": strategy}))

    assert code in {item.code for item in result.limitations}
    assert result.supported is False


def test_round_total_reads_the_envelope() -> None:
    assert federated_rules.round_total({"federated": {"rounds": 3}}) == 3
    assert federated_rules.round_total({"federated": {"rounds": 0}}) is None
    assert federated_rules.round_total(None) is None
    assert federated_rules.round_total({"split": {"id": "s", "version": 1}}) is None


def test_room_settings_are_read_back_from_a_stored_envelope() -> None:
    envelope = {"name": "federated", "federated": SETTINGS}

    assert federated_rules.room_settings(envelope) == SETTINGS
    assert federated_rules.room_settings({"name": "ordinary"}) is None
    assert federated_rules.room_settings({"name": "bad", "federated": {"rounds": 2}}) is None


def test_receipt_binds_the_config_text_with_an_empty_split() -> None:
    text = "mate:\n  device: auto\n"
    receipt = issue_receipt(text, "", COMMIT, [], "secret")

    verified = verify_receipt(receipt, text, "", "secret")

    assert verified["split_ref"] is None
    assert verified["split_sha256"] == hashlib.sha256(b"").hexdigest()
    with pytest.raises(DomainError, match="Validation receipt"):
        verify_receipt(receipt, text + "\n", "", "secret")


class _Worker:
    python = Path("/python")

    def identity(self) -> dict[str, str]:
        return {"executable": "/python", "prefix": "/", "python_version": "3"}

    def environment(self, environment: dict[str, str]) -> dict[str, str]:
        return environment


def test_prepare_writes_only_the_room_plan_and_forces_mate_epochs(tmp_path: Path) -> None:
    experiment_root = tmp_path / "state" / "experiments"
    settings = Settings(
        data_dir=tmp_path / "state",
        provider_root=tmp_path / "provider",
        source_roots={"demo": tmp_path / "source"},
    )
    coordinator = ExecutionCoordinator(
        settings,
        storage_root=tmp_path / "state",
        experiment_root=experiment_root,
        runtime_root=tmp_path / "runtime",
        provider_commit=COMMIT,
        worker=_Worker(),
        supervisor=object(),
        control=lambda *args, **kwargs: None,
        identity=lambda: COMMIT,
        ensure_runtime=lambda: None,
        components=lambda: [],
        environment=lambda: {},
    )
    coordinator.preflight = lambda *args, **kwargs: None  # type: ignore[method-assign]

    def control(operation: str, arguments: dict[str, object]) -> dict[str, object]:
        assert operation == operations.PREPARE
        directory = experiment_root / "experiment-1" / "runs" / "run"
        directory.mkdir(parents=True)
        config = yaml.safe_load(Path(str(arguments["config_path"])).read_text(encoding="utf-8"))
        (directory / "config.yaml").write_text(
            yaml.safe_dump(config, allow_unicode=True, sort_keys=False), encoding="utf-8"
        )
        return {
            "directory": str(directory),
            "config_sha256": "0" * 64,
            "runtime": _Worker().identity(),
        }

    coordinator.control = control  # type: ignore[method-assign]
    weights = tmp_path / "inputs" / "pretrain" / "model.safetensors"
    weights.parent.mkdir(parents=True)
    weights.write_bytes(b"weights")
    native = {
        "mate": {"seed": 7, "device": "cuda:0", "experiment": "experiment-1", "epochs": 99},
        "task": {"type": "BatteryLifeFederated"},
        "datafactory": {"type": "BatteryLifeDatasetFactory", "params": {"dataset": "demo"}},
    }
    config_path = experiment_root / "experiment-1" / "inputs" / "config.yaml"
    config_path.parent.mkdir(parents=True)
    config_path.write_text(yaml.safe_dump(native, allow_unicode=True), encoding="utf-8")
    materialized = {
        "experiment_id": "experiment-1",
        "intent_id": "intent-1",
        "config_path": str(config_path),
        "input_manifest_sha256": "manifest",
        "snapshot": {
            "native_config": native,
            "provider_commit": COMMIT,
            "components": [],
            "resources": {
                "kind": "train",
                "federated": SETTINGS,
                "checkpoint": {
                    "bundle_id": "bundle-1",
                    "directory": str(weights.parent),
                    "files": [
                        {
                            "role": "weights",
                            "name": "model.safetensors",
                            "sha256": "0" * 64,
                            "size": weights.stat().st_size,
                        }
                    ],
                },
            },
        },
    }

    prepared = coordinator.prepare(materialized)

    directory = Path(prepared["directory"])
    assert prepared["federated"] is True
    for absent in ("data_source_root", "workspace", "allowed_source_roots", "xq_raw_root"):
        assert absent not in prepared
    run_config = yaml.safe_load((directory / "config.yaml").read_text(encoding="utf-8"))
    assert run_config["mate"]["epochs"] == 1
    assert run_config["task"] == {"type": "BatteryLifeFederated"}
    assert run_config["datafactory"] == native["datafactory"]
    plan = json.loads((directory / "federated.json").read_text(encoding="utf-8"))
    assert plan == {
        "version": 1,
        "name": None,
        "strategy": {"name": "fedavg", "parameters": {}},
        "rounds": 2,
        "local_epochs": 1,
        "expected_clients": 2,
        "initial_weights": str(weights.resolve()),
    }
    assert not (directory / "federated").exists()
    assert not (directory / "split.json").exists()


def test_the_room_plan_carries_the_experiment_name(tmp_path: Path) -> None:
    from batteryland.providers.deeplatform.execution.federated_inputs import (
        federated_settings,
        write_room_plan,
    )

    named = federated_settings(SETTINGS | {"name": "联邦演示"})
    assert named["name"] == "联邦演示"
    write_room_plan(tmp_path, named, None)
    plan = json.loads((tmp_path / "federated.json").read_text(encoding="utf-8"))
    assert plan["name"] == "联邦演示"
    assert federated_settings(SETTINGS)["name"] is None
