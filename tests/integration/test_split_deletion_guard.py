"""A base split referenced by a generated federated partition cannot be deleted."""

import yaml

from tests.app_support import api_client
from tests.integration.test_federated_workflow import CONFIG, configure, stub_gateway

SETTINGS = {"method": "random", "client_count": 2, "seed": 7}


def test_split_deletion_is_refused_while_a_federated_row_references_it(settings) -> None:
    configured, base = configure(settings)
    config_text = yaml.safe_dump(
        {
            "batteryland": {
                "name": "referencing partition",
                "split": {"id": base["id"], "version": base["version"]},
                "federated": SETTINGS,
            },
            **yaml.safe_load(CONFIG),
        },
        allow_unicode=True,
        sort_keys=False,
    )
    with api_client(configured, start_monitor=False) as client:
        stub_gateway(client)
        validation = client.post(
            "/api/v1/training/validation",
            json={
                "config_text": config_text,
                "split_id": base["id"],
                "split_version": base["version"],
            },
        )
        assert validation.status_code == 200, validation.text
        validated = validation.json()["data"]
        created = client.post(
            "/api/v1/validated-experiments",
            json={
                "name": "referencing partition",
                "config_text": config_text,
                "split_text": validated["split_text"],
                "split_id": base["id"],
                "split_version": base["version"],
                "receipt": validated["receipt"],
            },
        )
        assert created.status_code == 201, created.text
        assert created.json()["data"]["federated_split_id"]

        refused = client.delete(f"/api/v1/splits/{base['id']}")
        assert refused.status_code == 409, refused.text
        assert refused.json()["data"]["error"] == "resource_in_use"
