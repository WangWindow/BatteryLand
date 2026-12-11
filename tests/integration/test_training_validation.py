"""The public validation API signs exact inputs through the local adapter."""

import hashlib
from dataclasses import replace
from uuid import uuid4

import pytest
import yaml

from batteryland.providers.deeplatform.gateway import PROVIDER_COMMIT
from tests.app_support import api_client
from tests.support import register_split, train_config


def with_envelope(
    config_text: str,
    *,
    name: str,
    split_id: str,
    split_version: int,
    checkpoint: str | None = None,
) -> str:
    document = yaml.safe_load(config_text)
    envelope: dict = {
        "name": name,
        "split": {"id": split_id, "version": split_version},
    }
    if checkpoint is not None:
        envelope["checkpoint"] = checkpoint
    return yaml.safe_dump(
        {"batteryland": envelope, **document},
        allow_unicode=True,
        sort_keys=False,
    )


def test_custom_split_is_supported_by_the_provider_data_factory(settings):
    configured = replace(settings, validation_secret="validation-secret")
    registered = register_split(
        configured,
        "custom",
        ("a.pkl", "b.pkl", "c.pkl"),
        {"train": ("a.pkl",), "val": ("b.pkl",), "test": ("c.pkl",)},
        root_alias="demo",
    )
    config = train_config(seed=7, experiment="custom", dataset="custom")
    with api_client(configured, start_monitor=False) as client:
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
    config = train_config(seed=7, experiment="custom", dataset="configured-name")
    with api_client(configured, start_monitor=False) as client:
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
    config = train_config(seed=7, experiment="custom", dataset="custom", task=task)
    with api_client(configured) as client:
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
        assert data["limitations"] == ["checkpoint_required"]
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


def test_yaml_envelope_is_verified_and_stored_as_native_config(settings):
    configured = replace(settings, validation_secret="validation-secret")
    registered = register_split(
        configured,
        "custom",
        ("a.pkl", "b.pkl", "c.pkl"),
        {"train": ("a.pkl",), "val": ("b.pkl",), "test": ("c.pkl",)},
        root_alias="demo",
    )
    split = registered["split"]
    config_text = with_envelope(
        train_config(seed=7, experiment="custom", dataset="custom"),
        name="YAML 实验",
        split_id=split["id"],
        split_version=split["version"],
    )
    captured: list[dict] = []
    with api_client(configured, start_monitor=False) as client:
        service = client.app.state.container.training_runs
        service.gateway.identity = lambda: PROVIDER_COMMIT
        service.gateway.validate_structure = lambda value: (
            captured.append(value) or {"valid": True, "components": []}
        )
        reference = {"split_id": split["id"], "split_version": split["version"]}
        validation = client.post(
            "/api/v1/training/validation",
            json={"config_text": config_text, **reference},
        )
        assert validation.status_code == 200, validation.text
        validated = validation.json()["data"]
        assert "batteryland" not in validated["config"]
        assert (
            validated["receipt"]["config_sha256"]
            == hashlib.sha256(config_text.encode()).hexdigest()
        )
        assert captured and all("batteryland" not in value for value in captured)

        body = {
            "name": "YAML 实验",
            "config_text": config_text,
            "split_text": validated["split_text"],
            **reference,
            "receipt": validated["receipt"],
        }
        mismatched_create = client.post(
            "/api/v1/validated-experiments",
            json=body | {"name": "另一个名字"},
        )
        assert mismatched_create.status_code == 422, mismatched_create.text
        assert mismatched_create.json()["data"]["error"] == "invalid_input"
        created = client.post("/api/v1/validated-experiments", json=body)
        assert created.status_code == 201, created.text
        identity = created.json()["data"]["id"]
        stored = client.get(f"/api/v1/validated-experiments/{identity}").json()["data"]
        assert stored["config_text"] == config_text
        assert "batteryland" not in stored["config"]

        renamed = client.put(
            f"/api/v1/validated-experiments/{identity}",
            json=body
            | {
                "expected_revision": 1,
                "name": "另一个名字",
            },
        )
        assert renamed.status_code == 422, renamed.text
        assert renamed.json()["data"]["error"] == "invalid_input"


def test_yaml_envelope_must_match_supplied_bindings(settings):
    configured = replace(settings, validation_secret="validation-secret")
    split = register_split(
        configured,
        "custom",
        ("a.pkl", "b.pkl", "c.pkl"),
        {"train": ("a.pkl",), "val": ("b.pkl",), "test": ("c.pkl",)},
        root_alias="demo",
    )["split"]
    config_text = with_envelope(
        train_config(seed=7, experiment="custom", dataset="custom"),
        name="YAML 实验",
        split_id=split["id"],
        split_version=split["version"],
    )
    with api_client(configured, start_monitor=False) as client:
        service = client.app.state.container.training_runs
        service.gateway.identity = lambda: PROVIDER_COMMIT
        service.gateway.validate_structure = lambda value: {"valid": True, "components": []}
        wrong_split = client.post(
            "/api/v1/training/validation",
            json={
                "config_text": config_text,
                "split_id": split["id"],
                "split_version": split["version"] + 1,
            },
        )
        assert wrong_split.status_code == 422, wrong_split.text
        assert wrong_split.json()["data"]["error"] == "invalid_input"

        checkpoint_id = str(uuid4())
        checkpoint_config = with_envelope(
            train_config(seed=7, experiment="custom", dataset="custom"),
            name="YAML 实验",
            split_id=split["id"],
            split_version=split["version"],
            checkpoint=checkpoint_id,
        )
        checkpoint = client.post(
            "/api/v1/training/validation",
            json={
                "config_text": checkpoint_config,
                "split_id": split["id"],
                "split_version": split["version"],
                "checkpoint_id": checkpoint_id,
            },
        )
        assert checkpoint.status_code == 422, checkpoint.text
        assert checkpoint.json()["data"]["error"] == "invalid_input"
