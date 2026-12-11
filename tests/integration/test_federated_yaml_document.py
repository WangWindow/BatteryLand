"""The optional YAML envelope on a federated experiment document."""

import yaml

from tests.app_support import api_client
from tests.integration.test_federated_workflow import (
    CONFIG,
    configure,
    create_federated_split,
    stub_gateway,
    validate,
)


def test_federated_yaml_envelope_is_validated_and_stored_without_metadata(settings):
    configured, base = configure(settings)
    with api_client(configured, start_monitor=False) as client:
        stub_gateway(client)
        federated = create_federated_split(client, base)
        config_text = yaml.safe_dump(
            {
                "batteryland": {
                    "name": "federated run",
                    "federated_split": federated["id"],
                },
                **yaml.safe_load(CONFIG),
            },
            allow_unicode=True,
            sort_keys=False,
        )

        validated = validate(client, config_text, federated["id"])

        assert validated["federated_split_id"] == federated["id"]
        assert "batteryland" not in validated["config"]
        created = client.post(
            "/api/v1/validated-experiments",
            json={
                "name": "federated run",
                "config_text": config_text,
                "split_text": validated["split_text"],
                "federated_split_id": federated["id"],
                "receipt": validated["receipt"],
            },
        )
        assert created.status_code == 201, created.text
        identity = created.json()["data"]["id"]
        stored = client.get(f"/api/v1/validated-experiments/{identity}").json()["data"]
        assert stored["config_text"] == config_text
        assert "batteryland" not in stored["config"]
