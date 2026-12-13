"""The DeepPlatform coordinator prepares one client with the ordinary data path."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import yaml

from batteryland.app.config import Settings
from batteryland.common.processes import ProcessSupervisor
from batteryland.common.training_runtime import TrainingRuntime
from batteryland.providers.deeplatform.execution.coordinator import ExecutionCoordinator

CONFIG = {
    "mate": {"seed": 7, "device": "cpu", "experiment": "room", "epochs": 1},
    "task": {"type": "BatteryLifeFederated"},
    "datafactory": {
        "type": "BatteryLifeDatasetFactory",
        "params": {"dataset": "the-room-value", "root_path": "the-room-value"},
    },
}


def coordinator(tmp_path: Path) -> ExecutionCoordinator:
    state = tmp_path / "state"
    state.mkdir()
    return ExecutionCoordinator(
        Settings(data_dir=state, source_roots={"demo": tmp_path / "source"}),
        storage_root=state,
        experiment_root=state / "experiments",
        runtime_root=tmp_path / "runtime",
        provider_commit="commit",
        worker=TrainingRuntime(Path(sys.executable)),
        supervisor=ProcessSupervisor(),
        control=lambda operation, arguments, **kwargs: (_ for _ in ()).throw(
            AssertionError("client preparation must not start a provider run")
        ),
        identity=lambda: "commit",
        ensure_runtime=lambda: None,
        components=lambda: [],
        environment=lambda: {},
    )


def test_client_preparation_reuses_the_operating_system_staging_path(tmp_path: Path) -> None:
    source = tmp_path / "source"
    source.mkdir()
    members = {}
    for name in ("a.pkl", "b.pkl", "c.pkl"):
        path = source / name
        path.write_bytes(name.encode())
        members[name] = path
    split = {"dataset": "demo", "train": ["a.pkl"], "val": ["b.pkl"], "test": ["c.pkl"]}
    data_pool = tmp_path / "state" / "experiments" / "experiment-1" / "data-pool"
    resources = {
        "kind": "train",
        "splits": {
            "split": {
                "provider_split": split,
                "batteries": [
                    {"file_name": name, "source_path": str(path)} for name, path in members.items()
                ],
                "source_roots": ["demo"],
                "workspace": None,
                "data_pool": str(data_pool),
            }
        },
    }
    room = tmp_path / "room"
    room.mkdir()
    (room / "config.yaml").write_text(yaml.safe_dump(CONFIG, sort_keys=False), encoding="utf-8")
    client = tmp_path / "federated-clients" / "client-1"
    client.mkdir(parents=True, mode=0o700)

    prepared = coordinator(tmp_path).prepare_federated_client(
        {
            "experiment_id": "experiment-1",
            "room_directory": str(room),
            "client_directory": str(client),
            "resources": resources,
        }
    )

    assert prepared == {
        "environment": {
            "BATTERYLAND_DATA_ROOT": str(data_pool),
            "BATTERYLAND_ALLOWED_SOURCE_ROOTS": json.dumps([str(source.resolve())]),
        }
    }
    written = yaml.safe_load((client / "config.yaml").read_text(encoding="utf-8"))
    workspace = tmp_path / "state" / "experiments" / "experiment-1" / "workspace"
    assert written["datafactory"]["params"] == {
        "dataset": "demo",
        "root_path": str(workspace),
        "split_file": str((client / "split.json").resolve()),
    }
    assert written["task"] == CONFIG["task"]
    assert written["mate"] == CONFIG["mate"]
    assert json.loads((client / "split.json").read_text(encoding="utf-8")) == split
    assert (workspace / "data" / "a.pkl").is_symlink()
    assert (workspace / "data" / "a.pkl").resolve() == members["a.pkl"].resolve()
