"""The public validation API signs exact inputs through the local adapter."""

from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from batteryland.api.app import create_app
from batteryland.experiments.training.gateway import PROVIDER_COMMIT
from tests.support import register_split


def test_custom_split_is_supported_by_the_batteryland_data_factory(settings):
    configured = replace(settings, validation_secret="validation-secret")
    registered = register_split(
        configured,
        "custom",
        ("a.pkl", "b.pkl", "c.pkl"),
        {"train": ("a.pkl",), "val": ("b.pkl",), "test": ("c.pkl",)},
        root_alias="demo",
    )
    config = """mate:
  seed: 7
  device: auto
  experiment: custom
datafactory:
  type: BatteryLandBatteryLifeDatasetFactory
  params:
    dataset: custom
"""
    with TestClient(create_app(configured, start_monitor=False)) as client:
        service = client.app.state.container.training_runs
        service.gateway.identity = lambda: PROVIDER_COMMIT
        service.gateway.validate_structure = lambda value: {
            "valid": True,
            "components": [{"scope": "model", "type": "Demo", "source_hash": "hash"}],
        }
        response = client.post(
            "/api/v1/training/validation",
            json={
                "config_text": config,
                "split_id": registered["split"]["id"],
                "split_version": registered["split"]["version"],
            },
        )
        assert response.status_code == 200, response.text
        data = response.json()["data"]
        assert data["receipt"]["execution_supported"] is True
        assert data["receipt"]["component_versions"] == ["model:Demo:hash"]
        assert data["limitations"] == []


def test_custom_split_rejects_a_dataset_name_that_differs_from_config(settings):
    configured = replace(settings, validation_secret="validation-secret")
    registered = register_split(
        configured,
        "different-name",
        ("a.pkl", "b.pkl", "c.pkl"),
        {"train": ("a.pkl",), "val": ("b.pkl",), "test": ("c.pkl",)},
        root_alias="demo",
    )
    config = """mate:
  seed: 7
  device: auto
  experiment: custom
datafactory:
  type: BatteryLandBatteryLifeDatasetFactory
  params:
    dataset: configured-name
"""
    with TestClient(create_app(configured, start_monitor=False)) as client:
        service = client.app.state.container.training_runs
        service.gateway.identity = lambda: PROVIDER_COMMIT
        service.gateway.validate_structure = lambda value: {
            "valid": True,
            "components": [],
        }
        response = client.post(
            "/api/v1/training/validation",
            json={
                "config_text": config,
                "split_id": registered["split"]["id"],
                "split_version": registered["split"]["version"],
            },
        )
        assert response.status_code == 422
        assert response.json()["data"]["error"] == "invalid_input"


@pytest.mark.parametrize("task", ["BatteryLifeEvaluate", "BatteryLifeFinetune"])
def test_checkpoint_tasks_validate_as_drafts_but_cannot_be_submitted(settings, task):
    configured = replace(settings, validation_secret="validation-secret")
    split = register_split(
        configured,
        "custom",
        ("a.pkl", "b.pkl", "c.pkl"),
        {"train": ("a.pkl",), "val": ("b.pkl",), "test": ("c.pkl",)},
        root_alias="demo",
    )["split"]
    config = f"""mate: {{seed: 7, device: auto, experiment: custom}}
task: {{type: {task}}}
datafactory:
  type: BatteryLandBatteryLifeDatasetFactory
  params: {{dataset: custom}}
"""
    with TestClient(create_app(configured)) as client:
        gateway = client.app.state.container.training_runs.gateway
        gateway.identity = lambda: PROVIDER_COMMIT
        gateway.validate_structure = lambda config: {"valid": True, "components": []}
        inputs = {
            "config_text": config,
            "split_id": split["id"],
            "split_version": split["version"],
        }
        response = client.post("/api/v1/training/validation", json=inputs)
        assert response.status_code == 200, response.text
        data = response.json()["data"]
        assert data["valid"] and not data["execution_supported"]
        assert data["limitations"] == ["checkpoint_task_not_supported"]
        created = client.post(
            "/api/v1/validated-experiments",
            json=inputs
            | {
                "name": "Draft",
                "split_text": data["split_text"],
                "receipt": data["receipt"],
            },
        )
        assert created.status_code == 201, created.text
        identity = created.json()["data"]["id"]
        submit = client.post(f"/api/v1/validated-experiments/{identity}/submit")
        assert submit.status_code == 501, submit.text
        assert submit.json()["data"]["error"] == "unsupported_capability"
        assert (
            client.get(f"/api/v1/validated-experiments/{identity}/status").json()["data"]["state"]
            == "draft"
        )
