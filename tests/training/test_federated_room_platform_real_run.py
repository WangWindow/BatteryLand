"""Opt-in GPU acceptance for the platform's separate-server room mode."""

from __future__ import annotations

import importlib
import json
import os
import socket
import sys
import threading
import time
from pathlib import Path
from typing import Any

import httpx
import pytest
import yaml
from fastapi.testclient import TestClient

from batteryland.api.app import create_app
from batteryland.app.composition import build_scheduler
from batteryland.app.config import DEFAULT_TRAINING_PYTHON, Settings
from batteryland.common.errors import DomainError
from batteryland.common.processes import ProcessSupervisor
from tests.support import register_split
from tests.training.test_federated_platform_real_run import CONFIG, _least_used_gpu

ROOT = Path(__file__).resolve().parents[2]
PROVIDER = ROOT / "src" / "deeplatform"
SOURCE = Path("/data/BatteryLife_Processed")
SERVER_SRC = Path(
    os.environ.get("BATTERYLAND_SERVER_SRC", str(Path.home() / "code/BatteryLand-server/src"))
)
TRAINING_PYTHON = Path(
    os.environ.get("BATTERYLAND_TRAINING_PYTHON", str(DEFAULT_TRAINING_PYTHON))
).expanduser()

pytestmark = [pytest.mark.training, pytest.mark.gpu]


def _free_port() -> int:
    with socket.socket() as bound:
        bound.bind(("127.0.0.1", 0))
        return int(bound.getsockname()[1])


def _wait_started(server: Any, thread: threading.Thread) -> None:
    deadline = time.monotonic() + 20
    while not server.started:
        assert thread.is_alive(), "Federated room server exited before startup"
        assert time.monotonic() < deadline, "Federated room server did not start"
        time.sleep(0.05)


def _wait_terminal(client: TestClient, scheduler: Any, identity: str) -> dict:
    deadline = time.monotonic() + 300
    while time.monotonic() < deadline:
        scheduler.tick()
        response = client.get(f"/api/v1/validated-experiments/{identity}")
        assert response.status_code == 200, response.text
        value = response.json()["data"]
        if value["state"] in {"succeeded", "failed", "stopped", "cancelled"}:
            return value
        time.sleep(0.5)
    raise AssertionError("Federated room experiment did not finish in five minutes")


def test_platform_room_finishes_two_rounds_with_final_weights(tmp_path: Path, monkeypatch) -> None:
    if not SOURCE.is_dir() or not TRAINING_PYTHON.is_file():
        pytest.skip("Room GPU acceptance requires the read-only BatteryLife data and runtime")
    if not SERVER_SRC.is_dir():
        pytest.skip("Room GPU acceptance requires BatteryLand-server src")
    gpu = _least_used_gpu()
    if gpu is None:
        pytest.skip("Room GPU acceptance requires an available GPU")

    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", gpu)
    monkeypatch.setenv("BATTERYLAND_FEDERATED_ROOM_MODE", "1")
    monkeypatch.setenv("BATTERYLAND_FEDERATED_OPERATOR_TOKEN", "room-acceptance-operator-token")
    monkeypatch.setenv("BATTERYLAND_ENV_FILE", str(tmp_path / "absent.env"))
    sys.path.insert(0, str(SERVER_SRC))
    import uvicorn

    server_settings = importlib.import_module("batteryland_server.rooms.manager").ServerSettings
    create_room_app = importlib.import_module("batteryland_server.server.app").create_app
    port = _free_port()
    base_url = f"http://127.0.0.1:{port}"
    monkeypatch.setenv("BATTERYLAND_FEDERATED_SERVER_URL", base_url)
    server = uvicorn.Server(
        uvicorn.Config(
            create_room_app(
                server_settings(
                    operator_token="room-acceptance-operator-token",
                    artifact_root=tmp_path / "server",
                    max_poll_seconds=2.0,
                )
            ),
            host="127.0.0.1",
            port=port,
            log_level="warning",
            access_log=False,
        )
    )
    thread = threading.Thread(target=server.run, daemon=True, name="f3-platform-server")
    thread.start()
    receipt_path: Path | None = None
    try:
        _wait_started(server, thread)
        settings = Settings(
            data_dir=tmp_path / "state",
            source_roots={"battery-life": SOURCE},
            training_python=TRAINING_PYTHON,
            validation_secret="room-acceptance-secret",
            auto_index_catalog=False,
        )
        original = json.loads(
            (PROVIDER / "datasets/batteryLife/data_split/CALCE.json").read_text(encoding="utf-8")
        )
        if len(original["train"]) < 2 or not original["val"] or not original["test"]:
            pytest.skip("CALCE has too few train/val/test members")
        members = (
            original["train"][0],
            original["train"][1],
            original["val"][0],
            original["test"][0],
        )
        registered = register_split(
            settings,
            "CALCE",
            members,
            {"train": members[:2], "val": members[2:3], "test": members[3:]},
            root_alias="battery-life",
        )
        app = create_app(settings, start_monitor=False)
        with TestClient(app) as client:
            config_text = yaml.safe_dump(
                {
                    "batteryland": {
                        "name": "room acceptance",
                        "split": {
                            "id": registered["split"]["id"],
                            "version": registered["split"]["version"],
                        },
                        "federated": {"method": "random", "client_count": 2, "seed": 7},
                    },
                    **CONFIG,
                },
                allow_unicode=True,
                sort_keys=False,
            )
            validation = client.post(
                "/api/v1/training/validation",
                json={
                    "config_text": config_text,
                    "split_id": registered["split"]["id"],
                    "split_version": registered["split"]["version"],
                },
            )
            assert validation.status_code == 200, validation.text
            validated = validation.json()["data"]
            assert validated["execution_supported"] is True, validated["limitations"]
            created = client.post(
                "/api/v1/validated-experiments",
                json={
                    "name": "room acceptance",
                    "config_text": config_text,
                    "split_text": validated["split_text"],
                    "split_id": registered["split"]["id"],
                    "split_version": registered["split"]["version"],
                    "receipt": validated["receipt"],
                },
            )
            assert created.status_code == 201, created.text
            identity = created.json()["data"]["id"]
            submitted = client.post(f"/api/v1/validated-experiments/{identity}/submit")
            assert submitted.status_code == 202, submitted.text
            receipt_path = (
                settings.data_dir / "experiments" / identity / "inputs" / "process-receipt.json"
            )
            scheduler = build_scheduler(app.state.container, data_dir=settings.data_dir)
            terminal = _wait_terminal(client, scheduler, identity)
            receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
            directory = Path(receipt["directory"])
            console = (directory / "console.log").read_text(encoding="utf-8", errors="replace")
            assert terminal["state"] == "succeeded", console[-8000:]
            assert "room-acceptance-operator-token" not in console
            room = json.loads((directory / "federated-room.json").read_text(encoding="utf-8"))
            result = json.loads((directory / "best_result.json").read_text(encoding="utf-8"))
            assert result["selection_rule"] == "last_round"
            assert result["epoch"] == 2
            assert result["validation_best_round"] is None
            assert result["test_predictions"] == []
            rows = [
                json.loads(line)
                for line in (directory / "metrics.jsonl").read_text(encoding="utf-8").splitlines()
            ]
            assert [row["epoch"] for row in rows] == [1, 2]
            clients_file = json.loads(
                (directory / "federated_clients.json").read_text(encoding="utf-8")
            )
            assert clients_file["selection_rule"] == "last_round"
            assert clients_file["last_round"] == 2
            assert clients_file["best_round"] is None
            assert clients_file["rounds"]["best"] is None
            last_clients = clients_file["rounds"]["last"]
            assert last_clients["round"] == 2
            assert {item["name"] for item in last_clients["clients"]} == {"client-1", "client-2"}
            assert all(
                item["samples"] > 0 and item["train"]["loss"] >= 0 and item["evaluation"] == {}
                for item in last_clients["clients"]
            )
            output = client.get(f"/api/v1/experiments/{identity}/results").json()["data"]
            assert output["selected_epoch"] == 2
            assert output["best_epoch"] is None
            bundles = client.get(
                "/api/v1/checkpoints", params={"source_experiment_id": identity}
            ).json()["data"]
            assert bundles["total"] == 1
            assert bundles["items"][0]["name"] == "room acceptance 的最后一轮权重"
            assert {entry["role"] for entry in bundles["items"][0]["files"]} == {"weights"}
            last = (
                tmp_path / "server" / room["room_id"] / "last" / "model.safetensors"
            ).read_bytes()
            assert (directory / "checkpoint" / "last" / "model.safetensors").read_bytes() == last
            with httpx.Client(base_url=base_url, trust_env=False, timeout=15) as operator:
                progress = operator.get(
                    f"/api/v1/operator/rooms/{room['room_id']}",
                    headers={"Authorization": "Bearer room-acceptance-operator-token"},
                )
            assert progress.status_code == 200, progress.text
            assert progress.json()["data"]["status"] == "completed"
            assert not list(settings.data_dir.rglob("join-secret"))
            assert not list((tmp_path / "server").rglob("join-secret"))
    finally:
        if receipt_path is not None and receipt_path.is_file():
            try:
                receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
                ProcessSupervisor().signal(receipt, "kill")
            except DomainError, OSError, ValueError:
                pass
        server.should_exit = True
        thread.join(timeout=15)
        assert not thread.is_alive(), "Federated room server did not stop"
        sys.path.remove(str(SERVER_SRC))
