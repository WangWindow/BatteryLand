"""The optional YAML envelope on a federated experiment document."""

from tests.app_support import api_client
from tests.integration.test_federated_computed_experiment import (
    configure,
    federated_document,
    save,
    validate,
)


def test_federated_yaml_envelope_is_validated_and_stored_without_metadata(settings):
    configured = configure(settings)
    config_text = federated_document()
    with api_client(configured, start_monitor=False) as client:
        validated = validate(client, config_text)

        assert "batteryland" not in validated["config"]
        created = save(client, "联邦演示", config_text, validated)
        assert created["config_text"] == config_text
        assert created["federated"]["expected_clients"] == 2
        assert "batteryland" not in created["config"]
