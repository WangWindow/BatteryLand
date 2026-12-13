"""The federated rooms list and create operations are a typed API contract."""

from batteryland.api.app import create_app

PATH = "/api/v1/federated/rooms"


def _schema(settings):
    return create_app(settings).openapi()["components"]["schemas"]


def test_room_operations_are_declared(settings):
    schema = create_app(settings).openapi()
    operations = schema["paths"][PATH]

    assert set(operations) == {"get", "post"}
    post = operations["post"]
    assert post["requestBody"]["content"]["application/json"]["schema"]["$ref"].endswith(
        "/ValidatedExperimentWrite"
    )
    assert post["responses"]["202"]["content"]["application/json"]["schema"]["$ref"].endswith(
        "/Envelope_FederatedRoomSummary_"
    )
    get = operations["get"]
    assert get["responses"]["200"]["content"]["application/json"]["schema"]["$ref"].endswith(
        "/Envelope_list_FederatedRoomSummary__"
    )


def test_room_summary_shape_is_frozen(settings):
    schemas = _schema(settings)
    envelope = schemas["Envelope_FederatedRoomSummary_"]
    ref = envelope["properties"]["data"]["$ref"]
    assert ref.endswith("/FederatedRoomSummary")

    summary = schemas[ref.removeprefix("#/components/schemas/")]
    assert set(summary["properties"]) == {
        "id",
        "name",
        "state",
        "phase",
        "joined",
        "expected_clients",
        "rounds",
        "completed_rounds",
        "strategy",
        "local_epochs",
        "created_at",
        "error",
    }
    assert set(summary["required"]) == set(summary["properties"])
    assert summary["additionalProperties"] is False
    assert summary["properties"]["strategy"]["$ref"].endswith("/FederatedRoomStrategy")
    phase = summary["properties"]["phase"]["anyOf"]
    assert {"type": "null"} in phase
    assert set(phase[0]["enum"]) == {
        "creating",
        "waiting",
        "training",
        "completed",
        "failed",
        "interrupted",
    }


def test_room_round_and_client_detail_shapes_are_frozen(settings):
    schemas = _schema(settings)

    room_round = schemas["FederatedRoomRound"]
    assert set(room_round["properties"]) == {"round", "train", "validation", "test"}
    assert set(room_round["required"]) == set(room_round["properties"])

    client_round = schemas["FederatedClientRound"]
    assert set(client_round["properties"]) == {
        "round",
        "samples",
        "loss",
        "validation",
        "test",
        "seconds",
    }
    assert set(client_round["required"]) == set(client_round["properties"])

    final = schemas["FederatedClientFinal"]
    assert set(final["properties"]) == {"round", "validation", "test"}
    assert set(final["required"]) == set(final["properties"])

    room = schemas["FederatedRoom"]
    assert set(room["properties"]) == {
        "room",
        "join_allowed",
        "join_blocked_reason",
        "rounds",
        "clients",
    }
    assert room["properties"]["rounds"]["items"]["$ref"].endswith("/FederatedRoomRound")
    assert room["properties"]["clients"]["items"]["$ref"].endswith("/FederatedRoomClient")
