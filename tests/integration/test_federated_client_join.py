"""A client joins a started federated room with one logical dataset of its own."""

from __future__ import annotations

import json
import sys
from dataclasses import replace
from pathlib import Path

import pytest
import yaml

from batteryland.app.config import Settings
from batteryland.experiments.training.runs import StartCommand
from batteryland.providers.deeplatform.federated.config import load_client_contract
from batteryland.providers.deeplatform.federated.room.room_preparation import (
    discover_join_requests,
)
from batteryland.providers.records import Decision
from tests.app_support import api_client
from tests.support import register_split, train_config

ROOM = {
    "expected_clients": 2,
    "rounds": 2,
    "local_epochs": 1,
    "strategy": {"name": "fedavg", "parameters": {}},
}
CONFIG = train_config(
    seed=7,
    experiment="federated",
    epochs=1,
    factory="FakeDatasetFactory",
    task="FakeFederated",
    model={"type": "FakeModel", "params": {}},
)
ORDINARY = train_config(
    seed=7,
    experiment="ordinary",
    factory="FakeDatasetFactory",
    task="FakeTrain",
    model={"type": "FakeModel", "params": {}},
)


def configure(settings: Settings) -> Settings:
    return replace(
        settings,
        provider="tests.providers.fake_provider:create_provider",
        validation_secret="federated-secret",
        auto_index_catalog=False,
        training_python=Path(sys.executable),
    )


def federated_document() -> str:
    document = yaml.safe_load(CONFIG)
    return yaml.safe_dump(
        {"batteryland": {"name": "联邦演示", "federated": ROOM}, **document},
        allow_unicode=True,
        sort_keys=False,
    )


def ordinary_document(split: dict) -> str:
    document = yaml.safe_load(ORDINARY)
    return yaml.safe_dump(
        {"batteryland": {"name": "ordinary", "split": split}, **document},
        allow_unicode=True,
        sort_keys=False,
    )


def validate(client, config_text: str, **body: object) -> dict:
    response = client.post("/api/v1/training/validation", json={"config_text": config_text, **body})
    assert response.status_code == 200, response.text
    return response.json()["data"]


def save(client, name: str, config_text: str, validated: dict, **body: object) -> dict:
    response = client.post(
        "/api/v1/validated-experiments",
        json={
            "name": name,
            "config_text": config_text,
            "split_text": validated["split_text"],
            "receipt": validated["receipt"],
            **body,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["data"]


def start_command(identity: str, config_text: str, validated: dict) -> StartCommand:
    return StartCommand(
        experiment_id=identity,
        intent_id="intent-1",
        resolved_device="cuda:0",
        config_text=config_text,
        split_text=validated["split_text"],
        split_id=None,
        split_version=None,
        receipt=validated["receipt"],
    )


def write_status(
    directory: Path,
    *,
    status: str = "running",
    phase: str = "waiting",
    expected_clients: int = 2,
    rounds: int = 2,
    completed_rounds: int = 0,
    joined: int = 0,
    clients: tuple[str, ...] = (),
    room_id: str | None = "room-1",
    error: str | None = None,
) -> None:
    document: dict = {
        "pid": 4242,
        "status": status,
        "phase": phase,
        "started_at": "2026-12-13T00:00:00+00:00",
        "joined": joined,
        "expected_clients": expected_clients,
        "rounds": rounds,
        "completed_rounds": completed_rounds,
        "clients": list(clients),
    }
    if room_id is not None:
        document["room_id"] = room_id
    if error is not None:
        document["error"] = error
    (directory / "status.json").write_text(json.dumps(document), encoding="utf-8")


def start_room(client, identity: str, config_text: str, validated: dict, **status: object) -> Path:
    container = client.app.state.container

    def spawn(prepared: dict) -> dict:
        write_status(Path(prepared["directory"]), **status)
        return prepared

    container.provider.spawn = spawn  # type: ignore[method-assign]
    process = container.training_runs.start(start_command(identity, config_text, validated))
    return Path(process["directory"])


def registered_split(settings: Settings, name: str = "other") -> dict:
    return register_split(
        settings,
        name,
        ("a.pkl", "b.pkl", "c.pkl"),
        {"train": ("a.pkl",), "val": ("b.pkl",), "test": ("c.pkl",)},
        root_alias="demo",
    )


def join(name: str, split: dict) -> dict:
    return {
        "name": name,
        "split_id": split["id"],
        "split_version": split["version"],
    }


def test_a_federated_room_is_null_and_closed_before_start(settings):
    configured = configure(settings)
    config_text = federated_document()
    with api_client(configured, start_monitor=False) as client:
        validated = validate(client, config_text)
        saved = save(client, "联邦演示", config_text, validated)

        response = client.get(f"/api/v1/validated-experiments/{saved['id']}/federated-clients")
        assert response.status_code == 200, response.text
        assert response.json()["data"] == {
            "room": None,
            "join_allowed": False,
            "join_blocked_reason": "实验尚未启动",
            "rounds": [],
            "clients": [],
        }

        split = registered_split(configured)
        refused = client.post(
            f"/api/v1/validated-experiments/{saved['id']}/federated-clients",
            json=join("client-1", split["split"]),
        )
        assert refused.status_code == 409, refused.text
        assert refused.json()["data"]["error"] == "conflict"
        assert "尚未启动" in refused.json()["message"]


def test_join_writes_the_four_files_and_the_room_plan_waits(settings):
    configured = configure(settings)
    config_text = federated_document()
    with api_client(configured, start_monitor=False) as client:
        validated = validate(client, config_text)
        saved = save(client, "联邦演示", config_text, validated)
        split = registered_split(configured, "other")
        room = start_room(client, saved["id"], config_text, validated)

        response = client.post(
            f"/api/v1/validated-experiments/{saved['id']}/federated-clients",
            json=join("calce-client", split["split"]),
        )
        assert response.status_code == 202, response.text
        assert response.json()["data"] == {
            "name": "calce-client",
            "dataset": {"id": split["split"]["id"], "version": 1, "name": "other"},
            "status": "preparing",
            "detail": None,
        }

        clients_root = room.parent / "federated-clients"
        directory = clients_root / "calce-client"
        assert directory.stat().st_mode & 0o777 == 0o700
        config = yaml.safe_load((directory / "config.yaml").read_text(encoding="utf-8"))
        binding = client.app.state.container.splits.execution_binding(
            split["split"]["id"], split["split"]["version"]
        )
        assert config["datafactory"]["params"]["dataset"] == "other"
        assert config["datafactory"]["params"]["root_path"] == (
            str(configured.data_dir / "experiments" / saved["id"] / "data-pool")
        )
        # The framework builds this factory before the task runs: it must read the
        # client's own split, or it would fall back to the provider's built-in one.
        assert config["datafactory"]["params"]["split_file"] == str(
            (directory / "split.json").resolve()
        )
        assert config["task"] == {"type": "FakeFederated"}
        assert config["mate"]["device"] == "cuda:0"
        assert config["mate"]["epochs"] == 1
        split_file = directory / "split.json"
        assert json.loads(split_file.read_text(encoding="utf-8")) == binding["provider_split"]
        contract = json.loads((directory / "federated.json").read_text(encoding="utf-8"))
        assert contract == {
            "version": 1,
            "client": {"name": "calce-client", "split_file": str(split_file)},
        }
        request = json.loads((directory / "federated-join.json").read_text(encoding="utf-8"))
        assert set(request) == {"name", "room", "dataset", "environment"}
        assert request["name"] == "calce-client"
        assert request["room"] == str(room)
        assert request["dataset"] == {
            "id": split["split"]["id"],
            "version": split["split"]["version"],
            "name": "other",
        }
        assert request["environment"] == {
            "BATTERYLAND_DATA_ROOT": str(
                configured.data_dir / "experiments" / saved["id"] / "data-pool"
            ),
            "BATTERYLAND_ALLOWED_SOURCE_ROOTS": json.dumps(
                [str(configured.source_roots["demo"].resolve())]
            ),
        }

        # The real engine reads the platform's files; the two halves cannot drift.
        discovered = discover_join_requests(room)
        assert [(item.name, item.directory) for item in discovered] == [("calce-client", directory)]
        assert discovered[0].environment == request["environment"]
        loaded = load_client_contract(directory / "federated.json")
        assert loaded.name == "calce-client"
        assert loaded.split_file == split_file

        status = client.get(f"/api/v1/validated-experiments/{saved['id']}/federated-clients")
        assert status.status_code == 200, status.text
        room_data = status.json()["data"]
        assert room_data["room"] == {
            "id": "room-1",
            "name": "联邦演示",
            "status": "waiting",
            "strategy": {"name": "fedavg", "parameters": {}},
            "local_epochs": 1,
            "joined": 0,
            "expected_clients": 2,
            "rounds": 2,
            "completed_rounds": 0,
            "error": None,
        }
        assert room_data["join_allowed"] is True
        assert room_data["join_blocked_reason"] is None
        assert room_data["rounds"] == []
        assert room_data["clients"] == [
            {
                "name": "calce-client",
                "dataset": {"id": split["split"]["id"], "version": 1, "name": "other"},
                "status": "preparing",
                "detail": None,
                "samples": None,
                "final": None,
                "rounds": [],
            }
        ]

        duplicate = client.post(
            f"/api/v1/validated-experiments/{saved['id']}/federated-clients",
            json=join("calce-client", split["split"]),
        )
        assert duplicate.status_code == 409, duplicate.text
        assert "已被占用" in duplicate.json()["message"]

        second = client.post(
            f"/api/v1/validated-experiments/{saved['id']}/federated-clients",
            json=join("hnei-client", split["split"]),
        )
        assert second.status_code == 202, second.text
        full = client.post(
            f"/api/v1/validated-experiments/{saved['id']}/federated-clients",
            json=join("third-client", split["split"]),
        )
        assert full.status_code == 409, full.text
        assert "已满" in full.json()["message"]
        status = client.get(f"/api/v1/validated-experiments/{saved['id']}/federated-clients")
        assert status.json()["data"]["join_allowed"] is False
        assert status.json()["data"]["join_blocked_reason"] == "客户端已满"


def test_client_states_follow_the_room_and_its_own_status(settings):
    configured = configure(settings)
    config_text = federated_document()
    with api_client(configured, start_monitor=False) as client:
        validated = validate(client, config_text)
        saved = save(client, "联邦演示", config_text, validated)
        split = registered_split(configured)
        room = start_room(client, saved["id"], config_text, validated)
        for name in ("client-1", "client-2"):
            response = client.post(
                f"/api/v1/validated-experiments/{saved['id']}/federated-clients",
                json=join(name, split["split"]),
            )
            assert response.status_code == 202, response.text
        clients_root = room.parent / "federated-clients"

        write_status(room, phase="waiting", joined=1, clients=("client-1",))
        states = client.get(
            f"/api/v1/validated-experiments/{saved['id']}/federated-clients"
        ).json()["data"]["clients"]
        assert {item["name"]: item["status"] for item in states} == {
            "client-1": "joining",
            "client-2": "preparing",
        }

        write_status(room, phase="training", joined=2, clients=("client-1", "client-2"))
        states = client.get(
            f"/api/v1/validated-experiments/{saved['id']}/federated-clients"
        ).json()["data"]["clients"]
        assert {item["name"]: item["status"] for item in states} == {
            "client-1": "training",
            "client-2": "training",
        }

        (clients_root / "client-1" / "status.json").write_text(
            json.dumps({"status": "completed"}), encoding="utf-8"
        )
        write_status(
            room,
            status="completed",
            phase="completed",
            joined=2,
            completed_rounds=2,
            clients=("client-1", "client-2"),
        )
        states = client.get(
            f"/api/v1/validated-experiments/{saved['id']}/federated-clients"
        ).json()["data"]["clients"]
        assert {item["name"]: item["status"] for item in states} == {
            "client-1": "completed",
            "client-2": "completed",
        }

        (clients_root / "client-2" / "federated-client.json").write_text(
            json.dumps({"detail": "client-2 failed after round 1"}),
            encoding="utf-8",
        )
        write_status(
            room,
            status="failed",
            phase="failed",
            joined=2,
            clients=("client-1", "client-2"),
            error="room stopped",
        )
        data = client.get(f"/api/v1/validated-experiments/{saved['id']}/federated-clients").json()[
            "data"
        ]
        states = {item["name"]: item for item in data["clients"]}
        assert states["client-1"]["status"] == "completed"
        assert states["client-2"]["status"] == "failed"
        assert states["client-2"]["detail"] == "client-2 failed after round 1"
        assert data["join_allowed"] is False
        assert data["join_blocked_reason"] == "联邦房间运行失败：room stopped"


def test_unknown_dataset_bad_name_and_unusable_dataset_are_refused(settings):
    configured = configure(settings)
    config_text = federated_document()
    with api_client(configured, start_monitor=False) as client:
        validated = validate(client, config_text)
        saved = save(client, "联邦演示", config_text, validated)
        split = registered_split(configured)
        start_room(client, saved["id"], config_text, validated)
        base = f"/api/v1/validated-experiments/{saved['id']}/federated-clients"

        unknown = client.post(
            base,
            json={"name": "client-1", "split_id": "missing", "split_version": 1},
        )
        assert unknown.status_code == 404, unknown.text
        assert unknown.json()["data"]["error"] == "not_found"

        invalid = client.post(
            base,
            json={"name": "client-1", "split_id": split["split"]["id"], "split_version": 0},
        )
        assert invalid.status_code == 422, invalid.text

        for bad_name in ("", " padded", "padded ", "a/b", "a\\b", "a\x00b", ".", "..", "x" * 65):
            response = client.post(
                base,
                json={
                    "name": bad_name,
                    "split_id": split["split"]["id"],
                    "split_version": 1,
                },
            )
            assert response.status_code == 422, (bad_name, response.text)
            assert response.json()["data"]["error"] == "invalid_input"

        provider = client.app.state.container.provider
        provider.evaluate = lambda config, split: Decision(  # type: ignore[method-assign]
            False, ("empty_training_partition",)
        )
        unusable = client.post(
            base,
            json=join("client-1", split["split"]),
        )
        assert unusable.status_code == 501, unusable.text
        assert unusable.json()["data"]["error"] == "unsupported_capability"
        assert unusable.json()["data"]["details"] == {"limitations": ["empty_training_partition"]}


def test_an_ordinary_experiment_refuses_both_routes(settings):
    configured = configure(settings)
    with api_client(configured, start_monitor=False) as client:
        split = registered_split(configured, "demo")
        config_text = ordinary_document(
            {"id": split["split"]["id"], "version": split["split"]["version"]}
        )
        validated = validate(
            client,
            config_text,
            split_id=split["split"]["id"],
            split_version=split["split"]["version"],
        )
        saved = save(
            client,
            "ordinary",
            config_text,
            validated,
            split_id=split["split"]["id"],
            split_version=split["split"]["version"],
        )
        base = f"/api/v1/validated-experiments/{saved['id']}/federated-clients"

        listed = client.get(base)
        assert listed.status_code == 409, listed.text
        assert listed.json()["data"]["error"] == "conflict"
        joined = client.post(
            base,
            json=join("client-1", split["split"]),
        )
        assert joined.status_code == 409, joined.text
        assert "不是联邦实验" in joined.json()["message"]


def test_an_unknown_experiment_is_not_found(settings):
    configured = configure(settings)
    with api_client(configured, start_monitor=False) as client:
        response = client.get(
            "/api/v1/validated-experiments/2f1bf40a-6f63-4f65-9c63-6b6b4f5b2a72/federated-clients"
        )
        assert response.status_code == 404, response.text
        assert response.json()["data"]["error"] == "not_found"


@pytest.mark.parametrize("name", ["client-1", "客户端-一"])
def test_plain_names_are_accepted(settings, name: str):
    configured = configure(settings)
    config_text = federated_document()
    with api_client(configured, start_monitor=False) as client:
        validated = validate(client, config_text)
        saved = save(client, "联邦演示", config_text, validated)
        split = registered_split(configured)
        start_room(client, saved["id"], config_text, validated)
        response = client.post(
            f"/api/v1/validated-experiments/{saved['id']}/federated-clients",
            json=join(name, split["split"]),
        )
        assert response.status_code == 202, response.text
