"""OpenAPI contract for the federated server controls and their models."""

from __future__ import annotations

from batteryland.api.app import create_app


def _schemas(settings) -> dict:
    return create_app(settings).openapi()["components"]["schemas"]


def test_the_three_control_paths_and_status_codes(settings) -> None:
    paths = create_app(settings).openapi()["paths"]

    assert paths["/api/v1/federated/server"]["get"]["responses"].keys() >= {"200", "422"}
    for path in (
        "/api/v1/federated/server/start",
        "/api/v1/federated/server/stop",
    ):
        responses = paths[path]["post"]["responses"]
        assert "202" in responses
        assert responses["202"]["content"]["application/json"]["schema"] == {
            "$ref": "#/components/schemas/Envelope_FederatedServerStatus_"
        }


def test_server_status_model_fields_are_the_frontend_contract(settings) -> None:
    status = _schemas(settings)["FederatedServerStatus"]

    assert set(status["properties"]) == {
        "status",
        "url",
        "error",
        "rooms",
        "strategies",
    }
    assert set(status["required"]) == set(status["properties"])


def test_room_summary_model_fields_are_the_frontend_contract(settings) -> None:
    summary = _schemas(settings)["FederatedServerRoomSummary"]

    assert set(summary["properties"]) == {
        "room_id",
        "name",
        "status",
        "round",
        "rounds",
        "expected_clients",
        "joined",
        "best_round",
        "failure",
    }
    assert set(summary["required"]) == set(summary["properties"])


def test_failure_and_strategy_models_match_the_contract(settings) -> None:
    schemas = _schemas(settings)

    failure = schemas["FederatedRoomFailure"]
    assert set(failure["properties"]) == {"reason", "detail"}
    assert set(failure["required"]) == {"reason", "detail"}

    strategy = schemas["FederatedServerStrategy"]
    assert set(strategy["properties"]) == {"name", "description"}
    assert set(strategy["required"]) == {"name", "description"}
