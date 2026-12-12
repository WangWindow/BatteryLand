"""Federated experiments through the public validation, submission and collection routes."""

from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient

from batteryland.app.composition import build_scheduler
from batteryland.datasets.federated import declaration
from batteryland.experiments.results.storage import LocalResultFiles
from batteryland.providers.deeplatform.gateway import PROVIDER_COMMIT
from tests.app_support import api_client
from tests.support import register_split, train_config

CONFIG = train_config(
    seed=7,
    experiment="federated",
    epochs=99,
    task={
        "type": "BatteryLifeFederated",
        "params": {
            "strategy": {"name": "fedavg", "parameters": {}},
            "rounds": 2,
            "local_epochs": 1,
        },
    },
    model={"type": "CPMLP", "params": {"d_model": 8, "d_ff": 8}},
)


class GpuSampler:
    def __init__(self) -> None:
        self.available = False

    def sample(self):
        return {
            "cpu_percent": 5,
            "memory_total": 100,
            "memory_available": 80,
            "gpus": (
                [
                    {
                        "cuda_index": 0,
                        "uuid": "GPU-test",
                        "total_bytes": 8 * 1024**3,
                        "free_bytes": 4 * 1024**3,
                        "process_pids": [123],
                    }
                ]
                if self.available
                else []
            ),
            "reason": None if self.available else "GPU unavailable",
        }


class FederatedTrainingStub:
    def __init__(self, storage_root: Path) -> None:
        self.storage_root = storage_root
        self.starts = 0
        self.alive = True
        self.identity = ""
        self.intent = ""
        self.directory: Path | None = None
        self.directory_ref = ""
        self.files = LocalResultFiles(storage_root)

    def start(self, body):
        self.starts += 1
        self.identity = str(body.experiment_id)
        self.intent = str(body.intent_id)
        assert body.resolved_device == "cuda:0"
        assert body.federated_split_id
        assert body.split_id is None
        self.directory = self.storage_root / "experiments" / self.identity / "runs" / "run"
        self.directory.mkdir(parents=True, exist_ok=True)
        self.directory_ref = self.directory.relative_to(self.storage_root).as_posix()
        return self.receipt()

    def receipt(self):
        return {
            "experiment_id": self.identity,
            "intent_id": self.intent,
            "pid": 123,
            "directory": str(self.directory),
            "directory_ref": self.directory_ref,
        }

    def status(self, identity):
        assert identity == self.identity
        return {
            "receipt": self.receipt(),
            "observation": {
                "identity_matches": True,
                "alive": self.alive,
                "exit_code": None if self.alive else 0,
                "provider_status": "running" if self.alive else "completed",
            },
        }

    def outputs(self, identity):
        assert identity == self.identity and self.directory is not None
        metrics = [
            {"epoch": 1, "train": {"loss": 0.5}, "validation": {"mape": 0.1}, "test": {"mape": 0.1}}
        ]
        if not self.alive:
            metrics.append(
                {
                    "epoch": 2,
                    "train": {"loss": 0.4},
                    "validation": {"mape": 0.2},
                    "test": {"mape": 0.2},
                }
            )
        (self.directory / "metrics.jsonl").write_text(
            "".join(json.dumps(row) + "\n" for row in metrics), encoding="utf-8"
        )
        best_result = {
            "epoch": 2,
            "train": {"loss": 0.4},
            "validation": {"mape": 0.2},
            "test": {"mape": 0.2},
            "test_predictions": [{"file_name": "d.pkl", "prediction": 1.0, "target": 2.0}],
            "selection_rule": "last_round",
            "validation_best_round": 1,
        }
        (self.directory / "best_result.json").write_text(json.dumps(best_result), encoding="utf-8")
        clients = {
            "selection_rule": "lowest_validation_mape",
            "best_round": 1,
            "last_round": 2,
            "rounds": {"best": {"round": 1, "clients": []}, "last": {"round": 2, "clients": []}},
        }
        (self.directory / "federated_clients.json").write_text(
            json.dumps(clients), encoding="utf-8"
        )
        for folder in ("best", "last"):
            directory = self.directory / "checkpoint" / folder
            directory.mkdir(parents=True, exist_ok=True)
            for name in ("model.safetensors", "label_scaler", "life_class_scaler"):
                (directory / name).write_bytes(f"{folder}-{name}".encode())
        (self.directory / "console.log").write_text("federated done\n", encoding="utf-8")
        return {"artifacts": self.files.scan(self.directory_ref, terminal=not self.alive)}

    def stop(self, identity, stage):
        raise AssertionError("stub should not be stopped")


def configure(settings):
    configured = replace(settings, validation_secret="federated-secret", auto_index_catalog=False)
    registered = register_split(
        configured,
        "demo",
        ("a.pkl", "b.pkl", "c.pkl", "d.pkl"),
        {"train": ("a.pkl", "b.pkl"), "val": ("c.pkl",), "test": ("d.pkl",)},
        root_alias="demo",
    )
    return configured, registered["split"]


def create_federated_split(client: TestClient, base: dict) -> dict:
    """Store a partition the way the computed experiment flow binds one."""
    container = client.app.state.container
    resolved = container.splits.get(base["id"], base["version"])
    settings = declaration.parse_settings({"method": "random", "client_count": 2, "seed": 42})
    prepared = container.federated_splits.prepare(resolved, settings)
    with container.database.unit_of_work() as unit:
        record, _ = unit.federated_splits.find_or_add(
            str(uuid4()),
            name="auto:" + prepared["content_hash"][:16],
            dataset=prepared["dataset"],
            base_split_id=prepared["base_split_id"],
            base_split_version=prepared["base_split_version"],
            content_hash=prepared["content_hash"],
            payload=prepared["payload"],
            method=prepared["method"],
            seed=prepared["seed"],
            client_count=prepared["client_count"],
            ratio=prepared["ratio"],
            alpha=prepared["alpha"],
        )
    return record


def stub_gateway(client: TestClient) -> None:
    gateway = client.app.state.container.training_runs.gateway
    gateway.identity = lambda: PROVIDER_COMMIT
    gateway.validate_structure = lambda config: {"valid": True, "components": []}


def validate(client: TestClient, config: str, federated_split_id: str) -> dict:
    response = client.post(
        "/api/v1/training/validation",
        json={"config_text": config, "federated_split_id": federated_split_id},
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


def test_federated_validate_create_submit_and_collect(settings):
    configured, base = configure(settings)
    with api_client(configured) as client:
        stub_gateway(client)
        federated = create_federated_split(client, base)

        validated = validate(client, CONFIG, federated["id"])
        assert validated["federated_split_id"] == federated["id"]
        assert validated["split_id"] is None and validated["split_version"] is None
        assert validated["split"] == federated["payload"]
        assert validated["execution_supported"] is True
        assert validated["receipt"]["split_ref"] == {"federated_id": federated["id"]}

        created = client.post(
            "/api/v1/validated-experiments",
            json={
                "name": "federated run",
                "config_text": CONFIG,
                "split_text": validated["split_text"],
                "federated_split_id": federated["id"],
                "receipt": validated["receipt"],
            },
        )
        assert created.status_code == 201, created.text
        identity = created.json()["data"]["id"]
        assert created.json()["data"]["federated_split_id"] == federated["id"]
        listing = client.get("/api/v1/validated-experiments").json()["data"]["items"]
        assert listing[0]["federated_split_id"] == federated["id"]

        assert client.post(f"/api/v1/validated-experiments/{identity}/submit").status_code == 202
        container = client.app.state.container
        sampler = GpuSampler()
        training = FederatedTrainingStub(configured.data_dir)
        scheduler = build_scheduler(
            container,
            data_dir=configured.data_dir,
            sampler=sampler,
            training=training,
        )
        scheduler.tick()
        assert scheduler.last_action == "waiting-for-gpu"
        sampler.available = True
        scheduler.tick()
        assert training.starts == 1
        scheduler.tick()

        jobs = client.get("/api/v1/scheduler/jobs").json()["data"]
        job = next(item for item in jobs if item["experiment_id"] == identity)
        assert job["progress"] == {
            "analyzed": 1,
            "failed": 0,
            "pending": 0,
            "total": 2,
            "job_total": 0,
            "job_done": 0,
            "unit": "round",
        }

        training.alive = False
        scheduler.tick()
        experiment = client.get(f"/api/v1/validated-experiments/{identity}").json()["data"]
        assert experiment["state"] == "succeeded", experiment

        metrics = client.get(
            f"/api/v1/experiments/{identity}/metrics", params={"page_size": 200}
        ).json()["data"]["items"]
        assert sorted({metric["epoch"] for metric in metrics}) == [1, 2]
        round_two = [
            metric for metric in metrics if metric["epoch"] == 2 and metric["name"] == "mape"
        ]
        assert {"validation", "test"} <= {metric["stage"] for metric in round_two}
        result = client.get(f"/api/v1/experiments/{identity}/results").json()["data"]
        assert result["best_epoch"] == 1
        assert result["selected_epoch"] == 2
        assert result["selection_rule"] == "last_round"
        assert result["warnings"] == []
        assert (
            next(
                metric
                for metric in result["metrics"]
                if metric["stage"] == "test" and metric["name"] == "mape"
            )["value"]
            == 0.2
        )

        bundles = client.get(
            "/api/v1/checkpoints", params={"source_experiment_id": identity}
        ).json()["data"]
        assert bundles["total"] == 2
        assert {item["name"] for item in bundles["items"]} == {
            "federated run 的最佳轮次权重",
            "federated run 的最后一轮权重",
        }
        for bundle in bundles["items"]:
            assert {item["role"] for item in bundle["files"]} == {
                "weights",
                "label_scaler",
                "life_class_scaler",
            }

        artifacts = client.get(f"/api/v1/experiments/{identity}/artifacts").json()["data"]
        client_artifact = next(
            item for item in artifacts if item["name"] == "federated_clients.json"
        )
        preview = client.get(f"/api/v1/artifacts/{client_artifact['id']}/preview/text")
        assert preview.status_code == 200, preview.text
        assert json.loads(preview.text)["selection_rule"] == "lowest_validation_mape"


def test_federated_validation_refuses_unknown_strategy_and_missing_support(settings):
    configured, base = configure(settings)
    with api_client(configured, start_monitor=False) as client:
        stub_gateway(client)
        federated = create_federated_split(client, base)
        unknown = CONFIG.replace("name: fedavg", "name: mystery")

        validated = validate(client, unknown, federated["id"])
        assert validated["execution_supported"] is False
        assert "federated_strategy_unknown" in validated["limitations"]
        assert any(
            detail["code"] == "federated_strategy_unknown"
            for detail in validated["limitation_details"]
        )

        missing = validate(client, CONFIG, "00000000-0000-4000-8000-000000000000")
        assert missing["execution_supported"] is False
        assert "federated_split_missing" in missing["limitations"]

        gateway = client.app.state.container.training_runs.gateway
        gateway.federated_support = lambda: None
        unsupported = validate(client, CONFIG, federated["id"])
        assert unsupported["execution_supported"] is False
        assert "federated_unsupported" in unsupported["limitations"]


def safetensors_blob(tag: int) -> bytes:
    payload = json.dumps({"tag": tag}, separators=(",", ":")).encode()
    return len(payload).to_bytes(8, "little") + payload


def test_federated_checkpoint_is_optional_and_checked_for_compatibility(settings):
    configured, base = configure(settings)
    with api_client(configured, start_monitor=False) as client:
        stub_gateway(client)
        gateway = client.app.state.container.training_runs.gateway
        gateway.check_checkpoint = lambda config, path: {"matches": True, "differences": []}
        federated = create_federated_split(client, base)
        component_id = next(
            item["id"]
            for item in client.get("/api/v1/components").json()["data"]
            if item["scope"] == "model" and item["type"] == "cpmlp"
        )
        uploaded = client.post(
            "/api/v1/checkpoints",
            data={"component_id": component_id},
            files={
                "file": (
                    "weights.safetensors",
                    safetensors_blob(1),
                    "application/octet-stream",
                )
            },
        )
        assert uploaded.status_code == 201, uploaded.text
        checkpoint_id = uploaded.json()["data"]["id"]

        response = client.post(
            "/api/v1/training/validation",
            json={
                "config_text": CONFIG,
                "federated_split_id": federated["id"],
                "checkpoint_id": checkpoint_id,
            },
        )
        assert response.status_code == 200, response.text
        validated = response.json()["data"]
        assert validated["execution_supported"] is True
        assert validated["checkpoint"]["matches"] is True
        assert validated["receipt"]["checkpoint_ref"]["id"] == checkpoint_id

        gateway = client.app.state.container.training_runs.gateway
        gateway.check_checkpoint = lambda config, path: {
            "matches": False,
            "differences": [{"name": "head.weight", "reason": "shape"}],
        }
        mismatch = client.post(
            "/api/v1/training/validation",
            json={
                "config_text": CONFIG,
                "federated_split_id": federated["id"],
                "checkpoint_id": checkpoint_id,
            },
        ).json()["data"]
        assert mismatch["execution_supported"] is False
        assert "checkpoint_model_mismatch" in mismatch["limitations"]
        assert mismatch["checkpoint"]["matches"] is False


def test_split_reference_must_be_exactly_one(settings):
    configured, base = configure(settings)
    with api_client(configured, start_monitor=False) as client:
        stub_gateway(client)
        federated = create_federated_split(client, base)

        both = client.post(
            "/api/v1/training/validation",
            json={
                "config_text": CONFIG,
                "split_id": base["id"],
                "split_version": base["version"],
                "federated_split_id": federated["id"],
            },
        )
        neither = client.post("/api/v1/training/validation", json={"config_text": CONFIG})
        partial = client.post(
            "/api/v1/training/validation",
            json={"config_text": CONFIG, "split_version": 1},
        )
        federated_plus_version = client.post(
            "/api/v1/training/validation",
            json={
                "config_text": CONFIG,
                "federated_split_id": federated["id"],
                "split_version": 1,
            },
        )

        for response in (both, neither, partial, federated_plus_version):
            assert response.status_code == 422, response.text
            assert response.json()["data"]["error"] == "invalid_input"


def test_federated_create_requires_a_matching_receipt(settings):
    configured, base = configure(settings)
    with api_client(configured, start_monitor=False) as client:
        stub_gateway(client)
        federated = create_federated_split(client, base)
        validated = validate(client, CONFIG, federated["id"])

        body = {
            "name": "tampered",
            "config_text": CONFIG + "\n",
            "split_text": validated["split_text"],
            "federated_split_id": federated["id"],
            "receipt": validated["receipt"],
        }
        response = client.post("/api/v1/validated-experiments", json=body)

        assert response.status_code == 422, response.text
        assert response.json()["data"]["error"] == "invalid_input"
