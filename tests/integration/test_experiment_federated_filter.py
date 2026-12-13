"""The validated-experiment list can split federated tasks from the rest."""

from __future__ import annotations

from dataclasses import replace
from uuid import uuid4

from fastapi.testclient import TestClient

from tests.app_support import api_client


def _seed(client: TestClient, name: str, task_type: str | None) -> None:
    container = client.app.state.container
    with container.database.unit_of_work() as unit:
        reference = f"experiment-{uuid4()}"
        document = unit.documents.publish("experiment_draft", reference, 1, {})
        unit.experiments.add(
            reference,
            {"name": name, "kind": "train"},
            document.id,
            {
                "split_document_id": None,
                "source_split_document_id": None,
                "target_split_document_id": None,
                "checkpoint_id": None,
            },
            {
                "source_id": None,
                "split_id": None,
                "model_type": None,
                "task_type": task_type,
                "requested_device": "auto",
                "source_domain": None,
                "target_domain": None,
            },
        )
        unit.validated_inputs.add(
            reference,
            1,
            {
                "config_text": "task:\n  type: test\n",
                "split_text": '{"dataset":"demo","train":[],"val":[],"test":[]}',
                "config_sha256": "config",
                "split_sha256": "split",
                "split_id": None,
                "split_version": None,
                "config": {},
                "split": {"train": [], "val": [], "test": []},
                "receipt": {},
                "provider_commit": "test",
            },
        )


def _listed_names(client: TestClient, federated: bool | None) -> set[str]:
    params = {} if federated is None else {"federated": str(federated).lower()}
    response = client.get("/api/v1/validated-experiments", params=params)
    assert response.status_code == 200, response.text
    return {item["name"] for item in response.json()["data"]["items"]}


def test_federated_filter_splits_mixed_experiments(settings):
    with api_client(settings) as client:
        _seed(client, "federated", "BatteryLifeFederated")
        _seed(client, "federated lower", "batterylifefederated")
        _seed(client, "ordinary", "BatteryLifeRun")
        _seed(client, "unknown", "MysteryTask")
        _seed(client, "untyped", None)

        assert _listed_names(client, None) == {
            "federated",
            "federated lower",
            "ordinary",
            "unknown",
            "untyped",
        }
        assert _listed_names(client, True) == {"federated", "federated lower"}
        assert _listed_names(client, False) == {"ordinary", "unknown", "untyped"}


def test_federated_filter_uses_the_configured_providers_federated_task(settings):
    configured = replace(
        settings,
        provider="tests.providers.fake_provider:create_provider",
        validation_secret="fake-provider-secret",
        auto_index_catalog=False,
    )
    with api_client(configured) as client:
        _seed(client, "fake federated", "FakeFederated")
        _seed(client, "deeplatform federated", "BatteryLifeFederated")
        _seed(client, "ordinary", "FakeTrain")

        assert _listed_names(client, True) == {"fake federated"}
        assert _listed_names(client, False) == {"deeplatform federated", "ordinary"}


def test_an_unknown_task_type_is_not_treated_as_federated(settings):
    with api_client(settings) as client:
        _seed(client, "unknown", "MysteryTask")

        assert _listed_names(client, True) == set()
        assert _listed_names(client, False) == {"unknown"}
