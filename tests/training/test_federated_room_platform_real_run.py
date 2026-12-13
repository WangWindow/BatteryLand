"""Opt-in GPU acceptance for the platform's separate-server room mode."""

from __future__ import annotations

import importlib
import json
import os
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

import pytest
import yaml
from fastapi.testclient import TestClient

from batteryland.api.app import create_app
from batteryland.app.composition import build_scheduler
from batteryland.app.config import DEFAULT_TRAINING_PYTHON, Settings
from batteryland.common.errors import DomainError
from batteryland.common.processes import ProcessSupervisor

SOURCE = Path("/data/BatteryLife_Processed")
SERVER_SRC = Path(
    os.environ.get("BATTERYLAND_SERVER_SRC", str(Path.home() / "code/BatteryLand-server/src"))
)
TRAINING_PYTHON = Path(
    os.environ.get("BATTERYLAND_TRAINING_PYTHON", str(DEFAULT_TRAINING_PYTHON))
).expanduser()

CONFIG = {
    "mate": {"seed": 7, "device": "auto", "experiment": "federated-room", "epochs": 99},
    "task": {"type": "BatteryLifeFederated"},
    "runtime": {
        "type": "accelerator",
        "name": "accelerator",
        "params": {"device": "@device"},
    },
    "datafactory": {
        "type": "BatteryLifeDatasetFactory",
        "params": {
            "dataset": "CALCE",
            "batch_size": 1,
            "num_workers": 0,
            "root_path": "datasets/batteryLife",
            "seq_len": 1,
            "eval_cycle_min": 1,
            "eval_cycle_max": 10,
            "charge_discharge_len": 30,
            "early_cycle_threshold": 10,
            "weighted_loss": False,
        },
    },
    "model": {
        "type": "CPMLP",
        "name": "model",
        "params": {
            "d_ff": 16,
            "d_model": 16,
            "charge_discharge_length": 30,
            "early_cycle_threshold": 10,
            "dropout": 0,
            "e_layers": 1,
            "d_layers": 1,
        },
    },
    "optimizers": {
        "type": "adamBuilder",
        "name": "optimizer",
        "params": {"model": "@model", "lr": 0.001},
    },
    "schedulers": {
        "type": "oneCycleLRBuilder",
        "name": "scheduler",
        "params": {"train_epochs": "@epochs", "max_lr": 0.001},
    },
    "loss": {"type": "mse"},
    "metric": [{"type": "mape"}],
}

pytestmark = [pytest.mark.training, pytest.mark.gpu]


def _free_port() -> int:
    with socket.socket() as bound:
        bound.bind(("127.0.0.1", 0))
        return int(bound.getsockname()[1])


def _least_used_gpu() -> str | None:
    try:
        result = subprocess.run(
            ["nvidia-smi", "--query-gpu=index,memory.used", "--format=csv,noheader,nounits"],
            capture_output=True,
            text=True,
            timeout=30,
        )
    except OSError, subprocess.SubprocessError:
        return None
    if result.returncode != 0:
        return None
    candidates: list[tuple[int, str]] = []
    for line in result.stdout.splitlines():
        parts = [part.strip() for part in line.split(",")]
        if len(parts) != 2:
            continue
        try:
            candidates.append((int(parts[1]), parts[0]))
        except ValueError:
            continue
    return min(candidates)[1] if candidates else None


def _wait_started(server: Any, thread: threading.Thread) -> None:
    deadline = time.monotonic() + 20
    while not server.started:
        assert thread.is_alive(), "Federated room server exited before startup"
        assert time.monotonic() < deadline, "Federated room server did not start"
        time.sleep(0.05)


def _wait_for_receipt(client: TestClient, scheduler: Any, receipt_path: Path) -> dict:
    deadline = time.monotonic() + 300
    while time.monotonic() < deadline:
        scheduler.tick()
        if receipt_path.is_file():
            return json.loads(receipt_path.read_text(encoding="utf-8"))
        time.sleep(0.5)
    raise AssertionError("The room controller did not start in five minutes")


def test_platform_room_starts_the_controller_with_the_room_plan(
    tmp_path: Path, monkeypatch
) -> None:
    if not SOURCE.is_dir() or not TRAINING_PYTHON.is_file():
        pytest.skip("Room GPU acceptance requires the read-only BatteryLife data and runtime")
    if not SERVER_SRC.is_dir():
        pytest.skip("Room GPU acceptance requires BatteryLand-server src")
    gpu = _least_used_gpu()
    if gpu is None:
        pytest.skip("Room GPU acceptance requires an available GPU")

    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", gpu)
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
        app = create_app(settings, start_monitor=False)
        with TestClient(app) as client:
            config_text = yaml.safe_dump(
                {
                    "batteryland": {
                        "name": "room acceptance",
                        "federated": {
                            "expected_clients": 2,
                            "rounds": 2,
                            "local_epochs": 1,
                            "strategy": {"name": "fedavg", "parameters": {}},
                        },
                    },
                    **CONFIG,
                },
                allow_unicode=True,
                sort_keys=False,
            )
            validation = client.post(
                "/api/v1/training/validation",
                json={"config_text": config_text},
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
            receipt = _wait_for_receipt(client, scheduler, receipt_path)
            directory = Path(receipt["directory"])
            plan = json.loads((directory / "federated.json").read_text(encoding="utf-8"))
            assert plan == {
                "version": 1,
                "strategy": {"name": "fedavg", "parameters": {}},
                "rounds": 2,
                "local_epochs": 1,
                "expected_clients": 2,
                "initial_weights": None,
            }
            assert not (directory / "federated").exists()
            # Part 2 extends this acceptance test to join two clients with
            # different locally chosen datasets and verify the final weights.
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
