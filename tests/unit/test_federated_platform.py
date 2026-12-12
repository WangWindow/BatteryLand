"""Platform-side federated experiment rules: descriptor, prepare, bundles, receipt."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
import yaml
from sqlalchemy.orm import Session

from batteryland.app.config import Settings
from batteryland.common.errors import DomainError
from batteryland.db.models import ArtifactRow, DocumentRow, ExperimentRow, ValidatedInputRow
from batteryland.experiments.checkpoints.service import CheckpointService
from batteryland.experiments.document.receipt import issue_receipt, verify_receipt
from batteryland.experiments.training import federated as federated_rules
from batteryland.experiments.training.runs import TrainingRunService
from batteryland.providers.deeplatform import operations
from batteryland.providers.deeplatform.execution.coordinator import ExecutionCoordinator
from batteryland.providers.deeplatform.federated.support import federated_support
from batteryland.providers.records import PROCESS_ORIGIN
from tests.app_support import open_database

COMMIT = "federated-test-commit"


class _TaskGateway:
    def tasks(self) -> list[dict[str, object]]:
        return []

    def task_descriptor(self, task_type: str):
        raise AssertionError("not used")

    def federated_support(self):
        return federated_support()


def test_task_descriptor_exposes_strategies_and_the_task_parameter_schema(tmp_path: Path) -> None:
    service = TrainingRunService(Settings(data_dir=tmp_path / "state"), _TaskGateway(), None)

    [descriptor] = service.tasks()

    assert descriptor["type"] == "BatteryLifeFederated"
    assert descriptor["kind"] == "federated"
    assert descriptor["schema"]["properties"]["strategy"]["properties"]["name"]["enum"] == [
        "fedavg",
        "fedprox",
        "fedopt",
        "scaffold",
    ]
    assert {item["name"] for item in descriptor["federated"]["strategies"]} == {
        "fedavg",
        "fedprox",
        "fedopt",
        "scaffold",
    }


def test_task_parameter_limitations_follow_the_provider_schema() -> None:
    config = {
        "task": {
            "type": "BatteryLifeFederated",
            "params": {
                "strategy": {"name": "fedprox", "parameters": {"mu": -1}},
                "rounds": 0,
                "local_epochs": "one",
            },
        }
    }

    checked = federated_rules.validate(config, federated_support())

    assert checked.parameters is None
    assert {item.code for item in checked.limitations} == {
        "federated_strategy_parameters_invalid",
        "federated_rounds_invalid",
        "federated_local_epochs_invalid",
    }

    valid = {
        "task": {
            "type": "BatteryLifeFederated",
            "params": {
                "strategy": {"name": "fedprox", "parameters": {"mu": 0.5}},
                "rounds": 2,
                "local_epochs": 1,
            },
        }
    }
    assert federated_rules.validate(valid, federated_support()).supported is True


@pytest.mark.parametrize(
    ("strategy", "parameters"),
    [
        ("fedopt", {"server_optimizer": "adam", "server_lr": 0.05}),
        ("scaffold", {"scaffold_server_lr": 0.5}),
    ],
)
def test_new_strategy_parameters_follow_their_schemas(
    strategy: str, parameters: dict[str, object]
) -> None:
    config = {
        "task": {
            "type": "BatteryLifeFederated",
            "params": {
                "strategy": {"name": strategy, "parameters": parameters},
                "rounds": 2,
                "local_epochs": 1,
            },
        }
    }
    assert federated_rules.validate(config, federated_support()).supported is True

    config["task"]["params"]["strategy"]["parameters"] = {"unknown": 1}
    checked = federated_rules.validate(config, federated_support())
    assert checked.supported is False
    assert [item.code for item in checked.limitations] == ["federated_strategy_parameters_invalid"]


@pytest.mark.parametrize(
    ("strategy", "parameters"),
    [
        ("fedopt", {"server_lr": 0}),
        ("fedopt", {"server_tau": 0}),
        ("fedopt", {"server_beta1": 1}),
        ("fedopt", {"server_beta2": 1}),
        ("scaffold", {"scaffold_server_lr": 0}),
    ],
)
def test_strategy_parameter_bounds_reject_what_the_runner_would_refuse(
    strategy: str, parameters: dict[str, object]
) -> None:
    config = {
        "task": {
            "type": "BatteryLifeFederated",
            "params": {
                "strategy": {"name": strategy, "parameters": parameters},
                "rounds": 2,
                "local_epochs": 1,
            },
        }
    }

    checked = federated_rules.validate(config, federated_support())

    assert checked.supported is False
    assert [item.code for item in checked.limitations] == ["federated_strategy_parameters_invalid"]


class _Worker:
    python = Path("/python")

    def identity(self) -> dict[str, str]:
        return {"executable": "/python", "prefix": "/", "python_version": "3"}

    def environment(self, environment: dict[str, str]) -> dict[str, str]:
        return environment


def test_prepare_writes_federated_inputs_and_forces_mate_epochs(tmp_path: Path) -> None:
    source = tmp_path / "source"
    source.mkdir()
    for name in ("a.pkl", "b.pkl", "c.pkl", "d.pkl"):
        (source / name).write_bytes(name.encode())
    experiment_root = tmp_path / "state" / "experiments"
    settings = Settings(
        data_dir=tmp_path / "state",
        provider_root=tmp_path / "provider",
        source_roots={"demo": source},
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
        data_formats=object.__new__(_DataFormats),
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
    config = {
        "mate": {"seed": 7, "device": "cuda:0", "experiment": "experiment-1", "epochs": 99},
        "task": {
            "type": "BatteryLifeFederated",
            "params": {
                "strategy": {"name": "fedprox", "parameters": {"mu": 0.1}},
                "rounds": 2,
                "local_epochs": 1,
            },
        },
        "datafactory": {"type": "BatteryLifeDatasetFactory", "params": {"dataset": "demo"}},
    }
    config_path = experiment_root / "experiment-1" / "inputs" / "config.yaml"
    config_path.parent.mkdir(parents=True)
    config_path.write_text(yaml.safe_dump(config, allow_unicode=True), encoding="utf-8")
    split_path = config_path.with_name("split.json")
    split_path.write_text("{}", encoding="utf-8")
    payload = {
        "dataset": "demo",
        "clients": [
            {"name": "client-1", "files": ["a.pkl"]},
            {"name": "client-2", "files": ["b.pkl"]},
        ],
        "val": ["c.pkl"],
        "test": ["d.pkl"],
    }
    materialized = {
        "experiment_id": "experiment-1",
        "intent_id": "intent-1",
        "config_path": str(config_path),
        "input_manifest_sha256": "manifest",
        "splits": {"split": {"path": str(split_path), "sha256": "0" * 64}},
        "snapshot": {
            "native_config": config,
            "provider_commit": COMMIT,
            "components": [],
            "resources": {
                "splits": {
                    "split": {
                        "provider_split": {
                            "dataset": "demo",
                            "train": ["a.pkl", "b.pkl"],
                            "val": ["c.pkl"],
                            "test": ["d.pkl"],
                        },
                        "source_roots": ["demo"],
                        "data_pool": str(tmp_path / "pool"),
                        "batteries": [
                            {"file_name": name, "source_path": str(source / name)}
                            for name in ("a.pkl", "b.pkl", "c.pkl", "d.pkl")
                        ],
                    }
                },
                "federated": {
                    "federated_split_id": "federated-1",
                    "payload": payload,
                    "clients": [
                        {"name": "client-1", "files": ["a.pkl"]},
                        {"name": "client-2", "files": ["b.pkl"]},
                    ],
                },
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
    run_config = yaml.safe_load((directory / "config.yaml").read_text(encoding="utf-8"))
    assert run_config["mate"]["epochs"] == 1
    assert run_config["task"]["type"] == "BatteryLifeFederated"
    federated = json.loads((directory / "federated.json").read_text(encoding="utf-8"))
    assert federated["version"] == 1
    assert federated["strategy"] == {"name": "fedprox", "parameters": {"mu": 0.1}}
    assert federated["rounds"] == 2
    assert federated["local_epochs"] == 1
    assert federated["initial_weights"] == str(weights.resolve())
    assert federated["selection"] == {
        "stage": "validation",
        "metric": "mape",
        "direction": "lowest",
    }
    assert [client["name"] for client in federated["clients"]] == ["client-1", "client-2"]
    for client, member in zip(federated["clients"], ("a.pkl", "b.pkl"), strict=True):
        document = json.loads(Path(client["split_file"]).read_text(encoding="utf-8"))
        assert document == {
            "dataset": "demo",
            "train": [member],
            "val": ["c.pkl"],
            "test": ["d.pkl"],
        }
    val = json.loads(Path(federated["val"]).read_text(encoding="utf-8"))
    test = json.loads(Path(federated["test"]).read_text(encoding="utf-8"))
    assert val == {"dataset": "demo", "train": [], "val": ["c.pkl"], "test": []}
    assert test == {"dataset": "demo", "train": [], "val": [], "test": ["d.pkl"]}


class _DataFormats:
    def read_split(self, content: bytes):
        from batteryland.providers.deeplatform.data_formats import split_manifest

        return split_manifest("", json.loads(content))


def test_receipt_binds_a_federated_split_by_id() -> None:
    config = "mate:\n  device: auto\n"
    split = '{"dataset":"demo","clients":[],"val":[],"test":[]}'
    receipt = issue_receipt(
        config,
        split,
        COMMIT,
        [],
        "secret",
        split_ref={"federated_id": "federated-1"},
    )

    verified = verify_receipt(
        receipt,
        config,
        split,
        "secret",
        split_ref={"federated_id": "federated-1"},
    )
    assert verified["split_ref"] == {"federated_id": "federated-1"}

    with pytest.raises(DomainError, match="Validation receipt"):
        verify_receipt(
            receipt,
            config,
            split,
            "secret",
            split_ref={"federated_id": "federated-2"},
        )


def test_register_run_creates_best_and_last_bundles(tmp_path: Path) -> None:
    storage = tmp_path / "state"
    experiment_id = "experiment-1"
    root = storage / "experiments" / experiment_id / "runs" / "run" / "checkpoint"
    files: list[tuple[str, str]] = []
    for folder in ("best", "last"):
        for name in ("model.safetensors", "label_scaler", "life_class_scaler"):
            path = root / folder / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(f"{folder}-{name}".encode())
            files.append((folder, name))
    config = {
        "task": {
            "type": "BatteryLifeFederated",
            "params": {
                "strategy": {"name": "fedavg", "parameters": {}},
                "rounds": 2,
                "local_epochs": 1,
            },
        },
        "model": {"type": "CPMLP", "params": {}},
    }
    database = open_database(storage / "platform.sqlite")
    with Session(database.engine) as session, session.begin():
        session.add(
            DocumentRow(
                id="document-1",
                kind="experiment",
                owner_id=experiment_id,
                version=1,
                sha256="0" * 64,
                storage_key="document-1",
                payload={},
            )
        )
    with Session(database.engine) as session, session.begin():
        session.add(
            ExperimentRow(
                id=experiment_id,
                name="联邦实验",
                kind="train",
                state="succeeded",
                draft_document_id="document-1",
            )
        )
    with Session(database.engine) as session, session.begin():
        session.add(
            ValidatedInputRow(
                experiment_id=experiment_id,
                version=1,
                config_text=json.dumps(config),
                split_text="{}",
                config_sha256="0" * 64,
                split_sha256="0" * 64,
                config=config,
                split={"clients": [], "val": [], "test": []},
                split_counts={"train": 0, "val": 0, "test": 0},
                receipt={},
                provider_commit=COMMIT,
            )
        )
    with Session(database.engine) as session, session.begin():
        for folder, name in files:
            relative = f"experiments/{experiment_id}/runs/run/checkpoint/{folder}/{name}"
            session.add(
                ArtifactRow(
                    experiment_id=experiment_id,
                    origin=PROCESS_ORIGIN,
                    kind="checkpoint",
                    name=name,
                    relative_key=relative,
                    sha256="a" * 64,
                    size=1,
                    availability="available",
                    is_directory=False,
                )
            )

    class _Provider:
        def task_for(self, config: dict):
            from batteryland.providers.records import TaskDescriptor

            return TaskDescriptor("federated", requires_checkpoint=False, evaluation_only=False)

    service = CheckpointService(
        database.unit_of_work,
        storage / "checkpoints",
        storage,
        1024 * 1024,
        provider=_Provider(),
    )

    first = service.register_run(experiment_id)

    assert first is not None
    assert first["name"] == "联邦实验 的最后一轮权重"
    with database.unit_of_work() as unit:
        bundles = unit.checkpoints.run_bundles(experiment_id)
    assert [bundle["name"] for bundle in bundles] == [
        "联邦实验 的最佳轮次权重",
        "联邦实验 的最后一轮权重",
    ]
    assert [sorted(file["role"] for file in bundle["files"]) for bundle in bundles] == [
        ["label_scaler", "life_class_scaler", "weights"],
        ["label_scaler", "life_class_scaler", "weights"],
    ]
    database.engine.dispose()
