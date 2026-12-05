"""Component lifecycle transitions, validation enforcement and source access."""

from dataclasses import replace

from fastapi.testclient import TestClient

from batteryland.api.app import create_app
from batteryland.experiments.training.gateway import PROVIDER_COMMIT
from tests.support import register_split

CONFIG = """mate:
  seed: 7
  device: auto
  experiment: custom
model:
  type: {model}
  name: model
  params: {{}}
datafactory:
  type: BatteryLandBatteryLifeDatasetFactory
  params:
    dataset: custom
"""
SOURCE = """from core.register.registryhub import R


@R.model.register('{name}')
class Model:
    marker = {marker}
"""


def component(client: TestClient, scope: str, name: str) -> dict:
    return next(
        item
        for item in client.get("/api/v1/components").json()["data"]
        if item["scope"] == scope and item["type"] == name
    )


def upload(client: TestClient, name: str, marker: int = 1) -> dict:
    response = client.post(
        "/api/v1/components/uploads",
        data={"scope": "model"},
        files={"file": (f"{name}.py", SOURCE.format(name=name, marker=marker), "text/x-python")},
    )
    assert response.status_code == 201, response.text
    return response.json()["data"]["components"][0]


def validated(client: TestClient, split: dict, config: str) -> dict:
    gateway = client.app.state.container.training_runs.gateway
    gateway.identity = lambda: PROVIDER_COMMIT
    gateway.validate_structure = lambda value: {"valid": True, "components": []}
    response = client.post(
        "/api/v1/training/validation",
        json={
            "config_text": config,
            "split_id": split["id"],
            "split_version": split["version"],
        },
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


def test_component_state_persists_across_a_container_restart(settings) -> None:
    with TestClient(create_app(settings)) as client:
        disabled = client.patch("/api/v1/components/model/cpmlp", json={"state": "disabled"})
        assert disabled.status_code == 200, disabled.text
        assert disabled.json()["data"]["state"] == "disabled"
        assert disabled.json()["data"]["origin"] == "provider"

    with TestClient(create_app(settings)) as client:
        value = component(client, "model", "cpmlp")
        assert value["state"] == "disabled"
        enabled = client.patch("/api/v1/components/model/cpmlp", json={"state": "enabled"})
        assert enabled.status_code == 200, enabled.text
        assert enabled.json()["data"]["state"] == "enabled"


def test_disabled_component_limits_validation_and_refuses_submission(settings) -> None:
    configured = replace(settings, validation_secret="validation-secret")
    split = register_split(
        configured,
        "custom",
        ("a.pkl", "b.pkl", "c.pkl"),
        {"train": ("a.pkl",), "val": ("b.pkl",), "test": ("c.pkl",)},
        root_alias="demo",
    )["split"]
    config = CONFIG.format(model="CPMLP")
    with TestClient(create_app(configured)) as client:
        allowed = validated(client, split, config)
        assert allowed["execution_supported"] is True
        assert allowed["limitations"] == []
        created = client.post(
            "/api/v1/validated-experiments",
            json={
                "name": "Draft",
                "config_text": config,
                "split_text": allowed["split_text"],
                "split_id": split["id"],
                "split_version": split["version"],
                "receipt": allowed["receipt"],
            },
        )
        assert created.status_code == 201, created.text
        identity = created.json()["data"]["id"]
        assert component(client, "model", "cpmlp")["referenced_by"] >= 1

        disabled = client.patch("/api/v1/components/model/cpmlp", json={"state": "disabled"})
        assert disabled.status_code == 200, disabled.text

        blocked = validated(client, split, config)
        assert blocked["execution_supported"] is False
        assert blocked["limitations"] == ["component_disabled"]
        assert blocked["limitation_details"] == [
            {
                "code": "component_disabled",
                "message": "Component model:cpmlp is disabled; enable it before running",
                "scope": "model",
                "type": "cpmlp",
            }
        ]
        refused = client.post(f"/api/v1/validated-experiments/{identity}/submit")
        assert refused.status_code == 501, refused.text
        assert "model:cpmlp" in refused.json()["message"]
        assert refused.json()["data"]["details"]["code"] == "component_disabled"

        client.patch("/api/v1/components/model/cpmlp", json={"state": "enabled"})
        allowed_again = validated(client, split, config)
        assert allowed_again["execution_supported"] is True
        assert allowed_again["limitations"] == []
        submitted = client.post(
            f"/api/v1/validated-experiments/{identity}/submit",
            headers={"x-test": "enabled"},
        )
        assert submitted.status_code == 202, submitted.text


def test_deleted_uploaded_component_is_removed_from_the_catalog(settings) -> None:
    with TestClient(create_app(settings)) as client:
        uploaded = upload(client, "LifecycleDemo", marker=3)
        relative = uploaded["resource_ref"].split(":", 1)[1]
        runtime = client.app.state.container.provider.runtime
        assert (runtime / relative).is_file()

        deleted = client.delete("/api/v1/components/model/LifecycleDemo")
        assert deleted.status_code == 200, deleted.text
        assert deleted.json()["data"]["state"] == "deleted"
        assert not (runtime / relative).exists()
        catalog = client.get("/api/v1/components").json()["data"]
        assert not any(item["type"] == "lifecycledemo" for item in catalog)
        assert client.get("/api/v1/components/model/LifecycleDemo/source").status_code == 404

        # Uploading the source again clears the tombstone for the fresh file.
        again = upload(client, "LifecycleDemo", marker=4)
        assert again["state"] == "enabled"
        assert component(client, "model", "lifecycledemo")["state"] == "enabled"


def test_provider_component_is_tombstoned_and_restored(settings) -> None:
    with TestClient(create_app(settings)) as client:
        deleted = client.delete("/api/v1/components/model/cpmlp")
        assert deleted.status_code == 200, deleted.text
        assert deleted.json()["data"]["state"] == "deleted"
        listed = component(client, "model", "cpmlp")
        assert listed["state"] == "deleted"
        source = client.get("/api/v1/components/model/cpmlp/source")
        assert source.status_code == 200, source.text
        assert source.json()["data"]["file_name"].endswith(".py")
        assert source.json()["data"]["state"] == "deleted"

        restored = client.post("/api/v1/components/model/cpmlp/restore")
        assert restored.status_code == 200, restored.text
        assert restored.json()["data"]["state"] == "enabled"
        assert client.post("/api/v1/components/model/cpmlp/restore").status_code == 409


def test_uploaded_component_source_update_keeps_identity(settings) -> None:
    with TestClient(create_app(settings)) as client:
        upload(client, "LifecycleUpdate", marker=1)
        before = client.get("/api/v1/components/model/LifecycleUpdate/source").json()["data"]
        assert "marker = 1" in before["source"]

        response = client.put(
            "/api/v1/components/model/LifecycleUpdate",
            files={
                "file": (
                    "LifecycleUpdate.py",
                    SOURCE.format(name="LifecycleUpdate", marker=2),
                    "text/x-python",
                )
            },
        )
        assert response.status_code == 200, response.text
        assert response.json()["data"]["type"] == "lifecycleupdate"
        after = client.get("/api/v1/components/model/LifecycleUpdate/source").json()["data"]
        assert "marker = 2" in after["source"]
        assert after["source_hash"] != before["source_hash"]
        assert component(client, "model", "lifecycleupdate")["source_hash"] == after["source_hash"]

        changed = client.put(
            "/api/v1/components/model/LifecycleUpdate",
            files={
                "file": (
                    "LifecycleUpdate.py",
                    SOURCE.format(name="DifferentModel", marker=3),
                    "text/x-python",
                )
            },
        )
        assert changed.status_code == 409, changed.text
        unchanged = client.get("/api/v1/components/model/LifecycleUpdate/source").json()["data"]
        assert "marker = 2" in unchanged["source"]


def test_only_uploaded_components_can_be_updated(settings) -> None:
    with TestClient(create_app(settings)) as client:
        response = client.put(
            "/api/v1/components/model/CPMLP",
            files={"file": ("CPMLP.py", SOURCE.format(name="CPMLP", marker=9), "text/x-python")},
        )
        assert response.status_code == 422, response.text
        assert response.json()["data"]["error"] == "invalid_input"
