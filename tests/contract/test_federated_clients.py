"""The federated client join and room status routes are a typed API contract."""

from batteryland.api.app import create_app

PATH = "/api/v1/validated-experiments/{experiment_id}/federated-clients"


def test_join_and_status_routes_are_declared(settings):
    schema = create_app(settings).openapi()
    operations = schema["paths"][PATH]

    assert set(operations) == {"get", "post"}
    post = operations["post"]
    assert post["requestBody"]["content"]["application/json"]["schema"]["$ref"].endswith(
        "/FederatedClientJoin"
    )
    assert post["responses"]["202"]["content"]["application/json"]["schema"]["$ref"].endswith(
        "/Envelope_FederatedClient_"
    )
    assert operations["get"]["responses"]["200"]["content"]["application/json"]["schema"][
        "$ref"
    ].endswith("/Envelope_FederatedRoom_")


def test_join_request_and_response_shapes_are_frozen(settings):
    schemas = create_app(settings).openapi()["components"]["schemas"]

    request = schemas["FederatedClientJoin"]
    assert set(request["properties"]) == {"name", "split_id", "split_version"}
    assert set(request["required"]) == {"name", "split_id", "split_version"}
    assert request["properties"]["split_version"]["minimum"] == 1.0
    assert request["additionalProperties"] is False

    dataset = schemas["FederatedDataset"]
    assert set(dataset["properties"]) == {"id", "version", "name"}
    assert set(dataset["required"]) == {"id", "version", "name"}

    client = schemas["FederatedClient"]
    assert set(client["properties"]) == {"name", "dataset", "status", "detail"}
    assert set(client["required"]) == {"name", "dataset", "status", "detail"}
    assert set(client["properties"]["status"]["enum"]) == {
        "preparing",
        "joining",
        "training",
        "completed",
        "failed",
        "interrupted",
    }

    room_client = schemas["FederatedRoomClient"]
    assert set(room_client["properties"]) == {
        "name",
        "dataset",
        "status",
        "detail",
        "samples",
        "final",
        "rounds",
    }
    assert set(room_client["required"]) == set(room_client["properties"])

    room_round = schemas["FederatedClientRound"]
    assert set(room_round["properties"]) == {
        "round",
        "samples",
        "loss",
        "validation",
        "test",
        "seconds",
    }
    assert set(room_round["required"]) == set(room_round["properties"])

    final = schemas["FederatedClientFinal"]
    assert set(final["properties"]) == {"round", "validation", "test"}
    assert set(final["required"]) == set(final["properties"])

    metrics = schemas["FederatedRoomRound"]
    assert set(metrics["properties"]) == {"round", "train", "validation", "test"}
    assert set(metrics["required"]) == set(metrics["properties"])

    room = schemas["FederatedRoomState"]
    assert set(room["properties"]) == {
        "id",
        "name",
        "status",
        "strategy",
        "local_epochs",
        "joined",
        "expected_clients",
        "rounds",
        "completed_rounds",
        "error",
    }
    assert set(room["required"]) == set(room["properties"])
    assert set(room["properties"]["status"]["enum"]) == {
        "creating",
        "waiting",
        "training",
        "completed",
        "failed",
        "interrupted",
    }

    envelope = schemas["FederatedRoom"]
    assert set(envelope["properties"]) == {
        "room",
        "join_allowed",
        "join_blocked_reason",
        "rounds",
        "clients",
    }
    assert set(envelope["required"]) == set(envelope["properties"])
