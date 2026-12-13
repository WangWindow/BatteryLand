"""Opt-in GPU acceptance for the whole federated room flow.

The real in-repo federated server runs in a thread on a free port.  The platform
validates, saves and starts a federated experiment; the room controller reaches
phase ``waiting``; two clients join through the platform API with different
logical datasets built from real battery files; the room completes; and the
usual result files plus both checkpoint bundles are checked.
"""

from __future__ import annotations

import json
import os
import socket
import subprocess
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
from tests.support import register_split

SOURCE = Path("/data/BatteryLife_Processed")
PROVIDER = Path(__file__).resolve().parents[2] / "src" / "deeplatform"
TRAINING_PYTHON = Path(
    os.environ.get("BATTERYLAND_TRAINING_PYTHON", str(DEFAULT_TRAINING_PYTHON))
).expanduser()
OPERATOR_TOKEN = "room-acceptance-operator-token"
ROUNDS = 2

CONFIG = {
    "mate": {"seed": 7, "device": "auto", "experiment": "federated-room", "epochs": 1},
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


# ---- server helpers (a parallel lane will swap these for a managed process) ----


def _start_federated_server(
    artifact_root: Path, operator_token: str
) -> tuple[Any, threading.Thread, str]:
    """Start the in-repo federated server on a free local port in a thread."""
    import uvicorn

    from batteryland_federated.rooms.manager import ServerSettings
    from batteryland_federated.server.app import create_app as create_room_app

    port = _free_port()
    server = uvicorn.Server(
        uvicorn.Config(
            create_room_app(
                ServerSettings(
                    operator_token=operator_token,
                    artifact_root=artifact_root,
                    max_poll_seconds=2.0,
                )
            ),
            host="127.0.0.1",
            port=port,
            log_level="warning",
            access_log=False,
        )
    )
    thread = threading.Thread(
        target=server.run,
        daemon=True,
        name="federated-platform-acceptance-server",
    )
    thread.start()
    deadline = time.monotonic() + 20
    while not server.started:
        assert thread.is_alive(), "Federated server exited before startup"
        assert time.monotonic() < deadline, "Federated server did not start"
        time.sleep(0.05)
    return server, thread, f"http://127.0.0.1:{port}"


def _stop_federated_server(server: Any, thread: threading.Thread) -> None:
    """Stop the in-repo federated server and join its thread."""
    server.should_exit = True
    thread.join(timeout=15)
    assert not thread.is_alive(), "Federated server did not stop"


# ---- platform helpers ----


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


def _provider_split(name: str) -> dict:
    path = PROVIDER / "datasets/batteryLife/data_split" / f"{name}.json"
    return json.loads(path.read_text(encoding="utf-8"))


def _register_dataset(settings: Settings, name: str) -> dict:
    """Create one logical dataset from a few real battery files."""
    split = _provider_split(name)
    selected = {partition: split[partition][0] for partition in ("train", "val", "test")}
    registered = register_split(
        settings,
        split["dataset"],
        tuple(selected.values()),
        {partition: (selected[partition],) for partition in ("train", "val", "test")},
        root_alias="battery-life",
    )
    return registered["split"]


def _wait_for_receipt(client: TestClient, scheduler: Any, receipt_path: Path) -> dict:
    deadline = time.monotonic() + 300
    while time.monotonic() < deadline:
        scheduler.tick()
        if receipt_path.is_file():
            return json.loads(receipt_path.read_text(encoding="utf-8"))
        time.sleep(0.5)
    raise AssertionError("The room controller did not start in five minutes")


def _wait_for_phase(room_directory: Path, phase: str, timeout: float = 120.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        path = room_directory / "status.json"
        if path.is_file():
            value = json.loads(path.read_text(encoding="utf-8"))
            if value.get("phase") == phase:
                return value
        time.sleep(0.2)
    raise AssertionError(f"The room controller did not reach phase {phase!r}")


def _wait_for_terminal(
    client: TestClient, scheduler: Any, identity: str, timeout: float = 900.0
) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        scheduler.tick()
        response = client.get(f"/api/v1/validated-experiments/{identity}")
        assert response.status_code == 200, response.text
        value = response.json()["data"]
        if value["state"] in {
            "succeeded",
            "failed",
            "stopped",
            "cancelled",
            "needs_reconciliation",
        }:
            return value
        time.sleep(0.5)
    raise AssertionError("The federated experiment did not reach a terminal state")


def test_the_platform_runs_two_clients_with_their_own_datasets(tmp_path: Path, monkeypatch) -> None:
    if not SOURCE.is_dir() or not TRAINING_PYTHON.is_file():
        pytest.skip("Room acceptance requires the read-only BatteryLife data and runtime")
    gpu = _least_used_gpu()
    if gpu is None:
        pytest.skip("Room acceptance requires an available GPU")

    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", gpu)
    monkeypatch.setenv("BATTERYLAND_FEDERATED_OPERATOR_TOKEN", OPERATOR_TOKEN)
    monkeypatch.setenv("BATTERYLAND_ENV_FILE", str(tmp_path / "absent.env"))
    settings = Settings(
        data_dir=tmp_path / "state",
        source_roots={"battery-life": SOURCE},
        training_python=TRAINING_PYTHON,
        validation_secret="room-acceptance-secret",
        auto_index_catalog=False,
    )
    calce = _register_dataset(settings, "CALCE")
    hnei = _register_dataset(settings, "HNEI")
    server, thread, base_url = _start_federated_server(tmp_path / "server", OPERATOR_TOKEN)
    monkeypatch.setenv("BATTERYLAND_FEDERATED_SERVER_URL", base_url)
    receipt: dict | None = None
    try:
        app = create_app(settings, start_monitor=False)
        with TestClient(app) as client:
            config_text = yaml.safe_dump(
                {
                    "batteryland": {
                        "name": "room acceptance",
                        "federated": {
                            "expected_clients": 2,
                            "rounds": ROUNDS,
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
            room_directory = Path(receipt["directory"])
            status = _wait_for_phase(room_directory, "waiting")
            assert status["expected_clients"] == 2
            assert status["rounds"] == ROUNDS

            for name, split, dataset in (
                ("calce-client", calce, "CALCE"),
                ("hnei-client", hnei, "HNEI"),
            ):
                response = client.post(
                    f"/api/v1/validated-experiments/{identity}/federated-clients",
                    json={
                        "name": name,
                        "split_id": split["id"],
                        "split_version": split["version"],
                    },
                )
                assert response.status_code == 202, response.text
                assert response.json()["data"]["dataset"]["name"] == dataset

            terminal = _wait_for_terminal(client, scheduler, identity)
            assert terminal["state"] == "succeeded", terminal

            metrics = [
                json.loads(line)
                for line in (room_directory / "metrics.jsonl")
                .read_text(encoding="utf-8")
                .splitlines()
                if line.strip()
            ]
            assert [row["epoch"] for row in metrics] == list(range(1, ROUNDS + 1))
            for row in metrics:
                assert isinstance(row["train"]["loss"], (int, float))
                assert row["validation"]
                assert row["test"]

            best = json.loads((room_directory / "best_result.json").read_text(encoding="utf-8"))
            assert best["selection_rule"] == "last_round"
            assert best["epoch"] == ROUNDS
            assert best["validation"]
            assert best["test"]

            detail = json.loads(
                (room_directory / "federated_clients.json").read_text(encoding="utf-8")
            )
            clients = detail["rounds"]["last"]["clients"]
            assert {item["name"]: item["dataset"]["name"] for item in clients} == {
                "calce-client": "CALCE",
                "hnei-client": "HNEI",
            }
            clients_root = room_directory.parent / "federated-clients"
            datasets = {
                name: json.loads((clients_root / name / "split.json").read_text(encoding="utf-8"))[
                    "dataset"
                ]
                for name in ("calce-client", "hnei-client")
            }
            assert datasets == {"calce-client": "CALCE", "hnei-client": "HNEI"}

            platform_status = client.get(
                f"/api/v1/validated-experiments/{identity}/federated-clients"
            )
            assert platform_status.status_code == 200, platform_status.text
            room_data = platform_status.json()["data"]
            assert room_data["room"]["status"] == "completed"
            assert {item["name"]: item["dataset"]["name"] for item in room_data["clients"]} == {
                "calce-client": "CALCE",
                "hnei-client": "HNEI",
            }

            last_weights = room_directory / "checkpoint" / "last" / "model.safetensors"
            assert last_weights.is_file() and last_weights.stat().st_size > 0
            bundles = client.get(
                "/api/v1/checkpoints",
                params={"source_experiment_id": identity},
            )
            assert bundles.status_code == 200, bundles.text
            last_bundle = next(
                item for item in bundles.json()["data"]["items"] if "最后一轮" in item["name"]
            )
            assert any(item["role"] == "weights" for item in last_bundle["files"])
            assert last_bundle["weights_sha256"]
    finally:
        if receipt is not None:
            try:
                ProcessSupervisor().signal(receipt, "kill")
            except DomainError, OSError, ValueError:
                pass
        _stop_federated_server(server, thread)
