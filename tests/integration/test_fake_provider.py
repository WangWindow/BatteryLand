"""The fake provider proves the plugin boundary end to end through HTTP routes.

The fake lives in ``tests/providers`` and is selected with the same
``module:factory`` setting a third-party plugin would use.  It launches a real
subprocess with the API interpreter and writes the run files BatteryLand's result
collector, artifact scanner and checkpoint registry consume.
"""

from __future__ import annotations

import logging
import time
from dataclasses import replace

from fastapi.testclient import TestClient

from batteryland.api.app import create_app
from batteryland.experiments.scheduler.factory import build_scheduler
from tests.support import register_split
from tests.waits import LIVENESS_TIMEOUT

SELECTOR = "tests.providers.fake_provider:create_provider"
REVISION = "fake-provider-v1"

CONFIG = """mate:
  seed: 7
  device: auto
  experiment: fake
datafactory:
  type: FakeDatasetFactory
  params:
    dataset: demo
task:
  type: FakeTrain
model:
  type: FakeModel
  name: model
  params: {}
"""

FINETUNE_CONFIG = CONFIG.replace("type: FakeTrain", "type: FakeFinetune")


class GpuSampler:
    """Report one free CUDA slot so the scheduler admits the run."""

    def sample(self) -> dict:
        return {
            "cpu_percent": 5,
            "memory_total": 100,
            "memory_available": 80,
            "gpus": [
                {
                    "cuda_index": 0,
                    "uuid": "GPU-fake",
                    "total_bytes": 8 * 1024**3,
                    "free_bytes": 4 * 1024**3,
                    "process_pids": [],
                }
            ],
            "reason": None,
        }


def _configured(settings):
    return replace(
        settings,
        provider=SELECTOR,
        validation_secret="fake-provider-secret",
        auto_index_catalog=False,
    )


def _register(settings) -> dict:
    return register_split(
        settings,
        "demo",
        ("a.pkl", "b.pkl", "c.pkl"),
        {"train": ("a.pkl",), "val": ("b.pkl",), "test": ("c.pkl",)},
        root_alias="demo",
    )


def _validate(client: TestClient, config: str, registered: dict) -> dict:
    response = client.post(
        "/api/v1/training/validation",
        json={
            "config_text": config,
            "split_id": registered["split"]["id"],
            "split_version": registered["split"]["version"],
        },
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _save(client: TestClient, name: str, config: str, validated: dict) -> dict:
    response = client.post(
        "/api/v1/validated-experiments",
        json={
            "name": name,
            "config_text": config,
            "split_text": validated["split_text"],
            "split_id": validated["split_id"],
            "split_version": validated["split_version"],
            "receipt": validated["receipt"],
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["data"]


def _run_to_terminal(client: TestClient, identity: str) -> str:
    container = client.app.state.container
    scheduler = build_scheduler(container, sampler=GpuSampler())
    state = "queued"
    deadline = time.monotonic() + LIVENESS_TIMEOUT
    while time.monotonic() < deadline:
        scheduler.tick()
        response = client.get(f"/api/v1/validated-experiments/{identity}")
        assert response.status_code == 200, response.text
        state = response.json()["data"]["state"]
        if state in {"succeeded", "failed", "stopped", "cancelled"}:
            return state
        time.sleep(0.02)
    return state


def test_fake_provider_is_selected_and_serves_catalog_tasks_and_schema(settings, caplog):
    configured = _configured(settings)

    with caplog.at_level(logging.INFO):
        with TestClient(create_app(configured)) as client:
            container = client.app.state.container
            assert container.provider.facts().name == "fake"
            assert container.provider.facts().revision == REVISION

            tasks = client.get("/api/v1/training/tasks")
            assert tasks.status_code == 200, tasks.text
            described = {item["type"]: item for item in tasks.json()["data"]}
            assert described["FakeTrain"]["kind"] == "train"
            assert described["FakeTrain"]["requires_checkpoint"] is False
            assert described["FakeFinetune"]["kind"] == "finetune"
            assert described["FakeFinetune"]["requires_checkpoint"] is True

            schema = client.get("/api/v1/training/config-schema")
            assert schema.status_code == 200, schema.text
            assert schema.json()["data"]["title"] == "Fake provider experiment configuration"

            components = client.get("/api/v1/components")
            assert components.status_code == 200, components.text
            catalog = {item["type"]: item for item in components.json()["data"]}
            assert {"fakemodel", "fakeoptimizer", "fakedatasetfactory"} <= set(catalog)
            assert catalog["fakemodel"]["origin"] == "provider"
            assert catalog["fakemodel"]["source_hash"]

            component_schema = client.get("/api/v1/components/model/fakemodel/schema")
            assert component_schema.status_code == 200, component_schema.text
            assert component_schema.json()["data"]["scope"] == "model"

            source = client.get("/api/v1/components/model/fakemodel/source")
            assert source.status_code == 200, source.text
            assert "class FakeModel" in source.json()["data"]["source"]

            # The fake does not pretend to provide model features; the pages get a
            # clear capability error instead of crashing.
            features = client.get("/api/v1/domain-shift/architectures")
            assert features.status_code == 501, features.text
            assert "model-feature capability" in features.json()["message"]

    assert f"provider: {REVISION}" in caplog.text


def test_fake_train_task_completes_with_results_and_a_checkpoint(settings):
    configured = _configured(settings)
    registered = _register(configured)

    with TestClient(create_app(configured)) as client:
        validated = _validate(client, CONFIG, registered)
        assert validated["execution_supported"] is True, validated
        assert validated["limitations"] == []
        assert validated["split_text"]

        saved = _save(client, "fake train", CONFIG, validated)
        identity = saved["id"]
        submitted = client.post(f"/api/v1/validated-experiments/{identity}/submit")
        assert submitted.status_code == 202, submitted.text

        assert _run_to_terminal(client, identity) == "succeeded"

        result = client.get(f"/api/v1/experiments/{identity}/results")
        assert result.status_code == 200, result.text
        data = result.json()["data"]
        assert data["best_epoch"] == 2
        assert data["version"] == 1
        assert any(item["stage"] == "test" and item["name"] == "mape" for item in data["metrics"])

        artifacts = client.get(f"/api/v1/experiments/{identity}/artifacts")
        assert artifacts.status_code == 200, artifacts.text
        names = {item["name"] for item in artifacts.json()["data"]}
        assert {"metrics.jsonl", "best_result.json"} <= names
        assert "model.safetensors" in names

        logs = client.get(f"/api/v1/experiments/{identity}/logs", params={"stream": "console"})
        assert logs.status_code == 200, logs.text
        assert "fake provider training finished" in logs.json()["data"]["text"]

        bundles = client.get("/api/v1/checkpoints", params={"source_experiment_id": identity})
        assert bundles.status_code == 200, bundles.text
        listing = bundles.json()["data"]
        assert listing["total"] == 1, listing
        bundle = listing["items"][0]
        assert bundle["origin"] == "run"
        assert bundle["source_experiment_id"] == identity
        assert bundle["model"]["type"] == "FakeModel"
        assert {item["role"] for item in bundle["files"]} == {
            "weights",
            "label_scaler",
            "life_class_scaler",
        }


def test_checkpoint_task_is_refused_without_a_checkpoint(settings):
    configured = _configured(settings)
    registered = _register(configured)

    with TestClient(create_app(configured)) as client:
        validated = _validate(client, FINETUNE_CONFIG, registered)
        assert validated["execution_supported"] is False
        assert "checkpoint_required" in validated["limitations"]
        assert validated["checkpoint"] is None

        saved = _save(client, "fake finetune", FINETUNE_CONFIG, validated)
        refused = client.post(f"/api/v1/validated-experiments/{saved['id']}/submit")
        assert refused.status_code == 501, refused.text
        assert refused.json()["data"]["error"] == "unsupported_capability"
