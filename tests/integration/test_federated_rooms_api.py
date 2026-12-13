"""The federated rooms API: create, list and read a room's training."""

from __future__ import annotations

import json
import sys
from dataclasses import replace
from pathlib import Path

import pytest
import yaml

from batteryland.app.config import Settings
from batteryland.experiments.training.runs import StartCommand
from tests.app_support import api_client
from tests.support import register_split, train_config

ROOMS = "/api/v1/federated/rooms"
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


def federated_document(name: str = "联邦演示") -> str:
    document = yaml.safe_load(CONFIG)
    return yaml.safe_dump(
        {"batteryland": {"name": name, "federated": ROOM}, **document},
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


def room_body(name: str, config_text: str, validated: dict, **extra: object) -> dict:
    return {
        "name": name,
        "config_text": config_text,
        "split_text": validated["split_text"],
        "receipt": validated["receipt"],
        **extra,
    }


class FakeServer:
    """The managed-server surface the rooms API uses, without a subprocess."""

    def __init__(self, *, running: bool = True) -> None:
        self.running = running
        self.results: dict[str, dict] = {}
        self.lookups: list[str] = []

    def connection(self) -> tuple[str, str] | None:
        return ("http://127.0.0.1:8317", "operator-token") if self.running else None

    def room_result(self, room_id: str) -> dict | None:
        self.lookups.append(room_id)
        return self.results.get(room_id)

    def stop(self) -> None:
        self.running = False


def install_server(client, *, running: bool = True) -> FakeServer:
    server = FakeServer(running=running)
    client.app.state.container.federated_server_process = server
    return server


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
    process = container.training_runs.start(
        StartCommand(
            experiment_id=identity,
            intent_id="intent-1",
            resolved_device="cuda:0",
            config_text=config_text,
            split_text=validated["split_text"],
            split_id=None,
            split_version=None,
            receipt=validated["receipt"],
        )
    )
    return Path(process["directory"])


def join(client, identity: str, name: str, split: dict) -> None:
    response = client.post(
        f"/api/v1/validated-experiments/{identity}/federated-clients",
        json={"name": name, "split_id": split["id"], "split_version": split["version"]},
    )
    assert response.status_code == 202, response.text


def room_result(
    *,
    status: str = "completed",
    completed_rounds: int = 2,
    round_results: list[dict] | None = None,
) -> dict:
    return {
        "room_id": "room-1",
        "name": "联邦演示",
        "status": status,
        "strategy": "fedavg",
        "rounds": 2,
        "completed_rounds": completed_rounds,
        "best_round": 2 if status == "completed" else None,
        "failure": None,
        "round_results": round_results or [],
    }


def metrics_round(number: int, scale: float) -> dict:
    return {
        "round": number,
        "clients": ["client-1", "client-2"],
        "samples": 10,
        "client_metrics": {
            "client-1": {
                "loss": 0.5 * scale,
                "val_mape": 0.2 * scale,
                "test_mape": 0.4 * scale,
                "unexpected": 7.0,
            },
            "client-2": {
                "loss": 0.4 * scale,
                "val_mape": 0.4 * scale,
                "test_mape": 0.6 * scale,
            },
        },
        "validation": {},
        "test": {},
    }


def client_summary(name: str, *, samples: list[int], final: bool = True) -> dict:
    return {
        "client": name,
        "room": "room-1",
        "status": "completed",
        "best_round": 2,
        "rounds_trained": len(samples),
        "failure": None,
        "detail": "",
        "rounds": [
            {
                "round": index,
                "samples": samples[index - 1],
                "metrics": {
                    "loss": 0.5 / index,
                    "val_mape": 0.2 / index,
                    "test_mape": 0.4 / index,
                    "ignored": 1.0,
                },
                "seconds": 1.5 * index,
            }
            for index in range(1, len(samples) + 1)
        ],
        "final": (
            {"round": len(samples), "metrics": {"val_mape": 0.15, "test_mape": 0.25, "ignored": 2}}
            if final
            else None
        ),
    }


def test_create_room_creates_and_submits_one_federated_experiment(settings):
    configured = configure(settings)
    config_text = federated_document()
    with api_client(configured, start_monitor=False) as client:
        install_server(client)
        validated = validate(client, config_text)

        response = client.post(ROOMS, json=room_body("联邦演示", config_text, validated))

        assert response.status_code == 202, response.text
        data = response.json()["data"]
        assert data["name"] == "联邦演示"
        assert data["state"] == "queued"
        assert data["phase"] is None
        assert data["joined"] == 0
        assert data["expected_clients"] == 2
        assert data["rounds"] == 2
        assert data["completed_rounds"] == 0
        assert data["strategy"] == {"name": "fedavg", "parameters": {}}
        assert data["local_epochs"] == 1
        assert data["error"] is None

        stored = client.get(f"/api/v1/validated-experiments/{data['id']}").json()["data"]
        assert stored["state"] == "queued"
        assert stored["federated"] == ROOM


def test_an_ordinary_document_is_refused_and_creates_nothing(settings):
    configured = configure(settings)
    with api_client(configured, start_monitor=False) as client:
        install_server(client)
        registered = register_split(
            configured,
            "demo",
            ("a.pkl", "b.pkl", "c.pkl"),
            {"train": ("a.pkl",), "val": ("b.pkl",), "test": ("c.pkl",)},
            root_alias="demo",
        )
        split = registered["split"]
        config_text = ordinary_document({"id": split["id"], "version": split["version"]})
        validated = validate(
            client, config_text, split_id=split["id"], split_version=split["version"]
        )

        response = client.post(
            ROOMS,
            json=room_body(
                "ordinary",
                config_text,
                validated,
                split_id=split["id"],
                split_version=split["version"],
            ),
        )

        assert response.status_code == 422, response.text
        assert response.json()["data"]["error"] == "invalid_input"
        assert "不是联邦实验" in response.json()["message"]
        assert client.get(ROOMS).json()["data"] == []
        assert client.get("/api/v1/validated-experiments").json()["data"]["total"] == 0


def test_a_stopped_server_refuses_the_room_and_creates_nothing(settings):
    configured = configure(settings)
    config_text = federated_document()
    with api_client(configured, start_monitor=False) as client:
        install_server(client, running=False)
        validated = validate(client, config_text)

        response = client.post(ROOMS, json=room_body("联邦演示", config_text, validated))

        assert response.status_code == 503, response.text
        assert response.json()["data"]["error"] == "provider_unavailable"
        assert response.json()["message"] == "联邦服务端未启动：请先到 联邦学习 → 服务端 启动服务端"
        assert client.get(ROOMS).json()["data"] == []
        assert client.get("/api/v1/validated-experiments").json()["data"]["total"] == 0


def test_list_rooms_reports_every_room_with_phase_and_counts(settings):
    configured = configure(settings)
    with api_client(configured, start_monitor=False) as client:
        install_server(client)
        first_config = federated_document("房间一")
        first_validated = validate(client, first_config)
        first = client.post(ROOMS, json=room_body("房间一", first_config, first_validated))
        assert first.status_code == 202, first.text
        first_id = first.json()["data"]["id"]
        start_room(
            client,
            first_id,
            first_config,
            first_validated,
            phase="training",
            joined=1,
            completed_rounds=1,
            clients=("client-1",),
        )

        second_config = federated_document("房间二")
        second_validated = validate(client, second_config)
        second = client.post(ROOMS, json=room_body("房间二", second_config, second_validated))
        assert second.status_code == 202, second.text

        data = client.get(ROOMS).json()["data"]

        assert [item["name"] for item in data] == ["房间二", "房间一"]
        newest, oldest = data
        assert newest["state"] == "queued"
        assert newest["phase"] is None
        assert newest["joined"] == 0
        assert oldest["state"] == "queued"
        assert oldest["phase"] == "training"
        assert oldest["joined"] == 1
        assert oldest["completed_rounds"] == 1
        assert oldest["error"] is None


def test_the_room_payload_grows_from_waiting_to_training_to_completed(settings):
    configured = configure(settings)
    config_text = federated_document()
    with api_client(configured, start_monitor=False) as client:
        server = install_server(client)
        validated = validate(client, config_text)
        created = client.post(ROOMS, json=room_body("联邦演示", config_text, validated))
        assert created.status_code == 202, created.text
        identity = created.json()["data"]["id"]

        before = client.get(f"/api/v1/validated-experiments/{identity}/federated-clients").json()[
            "data"
        ]
        assert before == {
            "room": None,
            "join_allowed": False,
            "join_blocked_reason": "实验尚未启动",
            "rounds": [],
            "clients": [],
        }

        split = register_split(
            configured,
            "other",
            ("a.pkl", "b.pkl", "c.pkl"),
            {"train": ("a.pkl",), "val": ("b.pkl",), "test": ("c.pkl",)},
            root_alias="demo",
        )["split"]
        room = start_room(client, identity, config_text, validated, phase="waiting")
        for name in ("client-1", "client-2"):
            join(client, identity, name, split)

        waiting = client.get(f"/api/v1/validated-experiments/{identity}/federated-clients").json()[
            "data"
        ]
        assert waiting["room"] == {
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
        assert waiting["rounds"] == []
        assert [
            (item["name"], item["samples"], item["final"], item["rounds"])
            for item in waiting["clients"]
        ] == [("client-1", None, None, []), ("client-2", None, None, [])]

        write_status(
            room,
            phase="training",
            joined=2,
            completed_rounds=1,
            clients=("client-1", "client-2"),
        )
        server.results["room-1"] = room_result(
            status="training", completed_rounds=1, round_results=[metrics_round(1, 1.0)]
        )

        training = client.get(f"/api/v1/validated-experiments/{identity}/federated-clients").json()[
            "data"
        ]
        assert training["room"]["status"] == "training"
        assert training["room"]["completed_rounds"] == 1
        assert training["rounds"] == [
            {
                "round": 1,
                "train": {"loss": pytest.approx(0.45)},
                "validation": {"mape": pytest.approx(0.3)},
                "test": {"mape": pytest.approx(0.5)},
            }
        ]
        for item in training["clients"]:
            assert item["samples"] is None
            assert item["final"] is None
            assert len(item["rounds"]) == 1
            row = item["rounds"][0]
            assert row["samples"] is None
            assert row["seconds"] is None
            assert row["loss"] is not None
            assert set(row["validation"]) == {"mape"}
            assert set(row["test"]) == {"mape"}

        (room / "federated-room-result.json").write_text(
            json.dumps(
                room_result(
                    round_results=[metrics_round(1, 1.0), metrics_round(2, 0.5)],
                )
            ),
            encoding="utf-8",
        )
        write_status(
            room,
            status="completed",
            phase="completed",
            joined=2,
            completed_rounds=2,
            clients=("client-1", "client-2"),
        )
        clients_root = room.parent / "federated-clients"
        for name, samples in (("client-1", [4, 3]), ("client-2", [6, 5])):
            (clients_root / name / "federated-client.json").write_text(
                json.dumps(client_summary(name, samples=samples)),
                encoding="utf-8",
            )
        # The archived file wins after completion; the server copy is deliberately wrong.
        server.results["room-1"] = room_result(
            status="training", completed_rounds=1, round_results=[metrics_round(1, 9.0)]
        )

        completed = client.get(
            f"/api/v1/validated-experiments/{identity}/federated-clients"
        ).json()["data"]
        assert completed["room"]["status"] == "completed"
        assert completed["rounds"] == [
            {
                "round": 1,
                "train": {"loss": pytest.approx(0.45)},
                "validation": {"mape": pytest.approx(0.3)},
                "test": {"mape": pytest.approx(0.5)},
            },
            {
                "round": 2,
                "train": {"loss": pytest.approx(0.225)},
                "validation": {"mape": pytest.approx(0.15)},
                "test": {"mape": pytest.approx(0.25)},
            },
        ]
        first = next(item for item in completed["clients"] if item["name"] == "client-1")
        assert first["samples"] == 3
        assert first["final"] == {
            "round": 2,
            "validation": {"mape": 0.15},
            "test": {"mape": 0.25},
        }
        assert first["rounds"] == [
            {
                "round": 1,
                "samples": 4,
                "loss": 0.5,
                "validation": {"mape": 0.2},
                "test": {"mape": 0.4},
                "seconds": 1.5,
            },
            {
                "round": 2,
                "samples": 3,
                "loss": 0.25,
                "validation": {"mape": 0.1},
                "test": {"mape": 0.2},
                "seconds": 3.0,
            },
        ]
        assert "unexpected" not in first["rounds"][0]["validation"]
        assert "ignored" not in first["final"]["validation"]


def test_a_missing_or_malformed_room_result_degrades_to_empty_rounds(settings):
    configured = configure(settings)
    config_text = federated_document()
    with api_client(configured, start_monitor=False) as client:
        install_server(client)
        validated = validate(client, config_text)
        created = client.post(ROOMS, json=room_body("联邦演示", config_text, validated))
        identity = created.json()["data"]["id"]
        room = start_room(
            client,
            identity,
            config_text,
            validated,
            status="completed",
            phase="completed",
            joined=2,
            completed_rounds=2,
            clients=("client-1", "client-2"),
        )

        missing = client.get(f"/api/v1/validated-experiments/{identity}/federated-clients")
        assert missing.status_code == 200, missing.text
        assert missing.json()["data"]["rounds"] == []

        (room / "federated-room-result.json").write_text("{broken", encoding="utf-8")
        malformed = client.get(f"/api/v1/validated-experiments/{identity}/federated-clients")
        assert malformed.status_code == 200, malformed.text
        assert malformed.json()["data"]["rounds"] == []
