"""Opt-in acceptance: a federated experiment through the public platform flow."""

from __future__ import annotations

import json
import subprocess
import time
from pathlib import Path

import pytest
import yaml
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from batteryland.api.app import create_app
from batteryland.app.composition import build_scheduler
from batteryland.app.config import DEFAULT_TRAINING_PYTHON, Settings
from batteryland.db.models import FederatedSplitRow
from tests.support import register_split

ROOT = Path(__file__).resolve().parents[2]
PROVIDER = ROOT / "src" / "deeplatform"
SOURCE = Path("/data/BatteryLife_Processed")
CONFIG = {
    "mate": {"seed": 7, "device": "auto", "experiment": "federated-platform", "epochs": 99},
    "task": {
        "type": "BatteryLifeFederated",
        "params": {
            "strategy": {"name": "fedavg", "parameters": {}},
            "rounds": 2,
            "local_epochs": 1,
        },
    },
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
    "metric": [
        {"type": "mape"},
        {"type": "accuracy", "name": "acc15", "params": {"k": 0.15}},
        {"type": "rmse"},
    ],
    "validate": {
        "type": "batteryLifeValidate",
        "params": {"used_metric": {"mape": "@mape", "acc15": "@acc15", "rmse": "@rmse"}},
    },
}

pytestmark = [pytest.mark.training, pytest.mark.gpu]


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


def _wait_terminal(client: TestClient, container, scheduler, identity: str) -> dict:
    deadline = time.monotonic() + 620
    while time.monotonic() < deadline:
        scheduler.tick()
        value = client.get(f"/api/v1/validated-experiments/{identity}").json()["data"]
        if value["state"] in {"succeeded", "failed", "stopped", "cancelled"}:
            return value
        time.sleep(0.5)
    raise AssertionError("Federated experiment did not finish in ten minutes")


def test_real_federated_experiment_through_the_platform_api(tmp_path: Path, monkeypatch) -> None:
    if not SOURCE.is_dir() or not DEFAULT_TRAINING_PYTHON.is_file():
        pytest.skip("Federated acceptance requires BatteryLife data and the training runtime")
    gpu = _least_used_gpu()
    if gpu is None:
        pytest.skip("Federated acceptance requires nvidia-smi to select a GPU")
    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", gpu)
    settings = Settings(
        data_dir=tmp_path / "state",
        source_roots={"battery-life": SOURCE},
        training_python=Settings.from_env().training_python,
        validation_secret="federated-real-secret",
        auto_index_catalog=False,
    )
    provider_split = json.loads(
        (PROVIDER / "datasets/batteryLife/data_split/CALCE.json").read_text(encoding="utf-8")
    )
    names = tuple(
        name for partition in ("train", "val", "test") for name in provider_split[partition]
    )
    if len(provider_split["train"]) < 2 or not provider_split["val"] or not provider_split["test"]:
        pytest.skip("CALCE split is too small for a two-client acceptance run")
    registered = register_split(
        settings,
        "CALCE",
        names,
        {partition: tuple(provider_split[partition]) for partition in ("train", "val", "test")},
        root_alias="battery-life",
    )
    app = create_app(settings, start_monitor=False)
    with TestClient(app) as client:
        container = app.state.container
        config_text = yaml.safe_dump(
            {
                "batteryland": {
                    "name": "CALCE federated",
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
        assert validated["federated_split_id"] is None
        summary = validated["federated"]
        assert summary is not None
        created = client.post(
            "/api/v1/validated-experiments",
            json={
                "name": "real federated",
                "config_text": config_text,
                "split_text": validated["split_text"],
                "split_id": registered["split"]["id"],
                "split_version": registered["split"]["version"],
                "receipt": validated["receipt"],
            },
        )
        assert created.status_code == 201, created.text
        identity = created.json()["data"]["id"]
        federated_split_id = created.json()["data"]["federated_split_id"]
        with container.database.unit_of_work() as unit:
            assert unit.session.scalar(select(func.count()).select_from(FederatedSplitRow)) == 1
            federated = unit.federated_splits.find_by_content_hash(summary["content_hash"])
        assert federated is not None
        assert federated["id"] == federated_split_id
        assert federated["name"] == "auto:" + summary["content_hash"][:16]
        submitted = client.post(f"/api/v1/validated-experiments/{identity}/submit")
        assert submitted.status_code == 202, submitted.text

        scheduler = build_scheduler(container, data_dir=settings.data_dir)
        result = _wait_terminal(client, container, scheduler, identity)
        receipt_path = (
            settings.data_dir / "experiments" / identity / "inputs" / "process-receipt.json"
        )
        directory = Path(json.loads(receipt_path.read_text(encoding="utf-8"))["directory"])
        console = (directory / "console.log").read_text(encoding="utf-8", errors="replace")
        assert result["state"] == "succeeded", console[-8000:]

        assert "Federated round 1/2" in console
        assert "Federated round 2/2" in console
        rows = [
            json.loads(line)
            for line in (directory / "metrics.jsonl").read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        assert [row["epoch"] for row in rows] == [1, 2]
        assert all(row["validation"]["mape"] >= 0 for row in rows)
        saved_config = yaml.safe_load((directory / "config.yaml").read_text(encoding="utf-8"))
        assert saved_config["mate"]["epochs"] == 1
        federated_config = json.loads((directory / "federated.json").read_text(encoding="utf-8"))
        assert len(federated_config["clients"]) == 2
        assert (directory / "federated_clients.json").is_file()

        bundles = client.get(
            "/api/v1/checkpoints", params={"source_experiment_id": identity}
        ).json()["data"]
        assert bundles["total"] == 2
        assert {item["name"] for item in bundles["items"]} == {
            "real federated 的最佳轮次权重",
            "real federated 的最后一轮权重",
        }
        for bundle in bundles["items"]:
            assert {item["role"] for item in bundle["files"]} == {
                "weights",
                "label_scaler",
                "life_class_scaler",
            }
        artifacts = client.get(f"/api/v1/experiments/{identity}/artifacts").json()["data"]
        clients_artifact = next(
            item for item in artifacts if item["name"] == "federated_clients.json"
        )
        preview = client.get(f"/api/v1/artifacts/{clients_artifact['id']}/preview/text")
        assert preview.status_code == 200, preview.text
        assert json.loads(preview.text)["best_round"] >= 1
