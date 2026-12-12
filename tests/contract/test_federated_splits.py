from batteryland.api.app import create_app


def test_federated_split_routes_and_shapes_are_declared(settings) -> None:
    schema = create_app(settings).openapi()
    paths = schema["paths"]

    assert "/api/v1/federated-splits" not in paths
    assert "/api/v1/federated-splits/preview" in paths
    assert "/api/v1/federated-splits/{split_id}" in paths
    assert "/api/v1/federated-splits/{split_id}/members" in paths
    assert set(paths["/api/v1/federated-splits/preview"]) == {"post"}
    assert set(paths["/api/v1/federated-splits/{split_id}"]) == {"get"}
    assert set(paths["/api/v1/federated-splits/{split_id}/members"]) == {"get"}

    schemas = schema["components"]["schemas"]
    assert "FederatedSplitWrite" not in schemas
    generate = schemas["FederatedSplitGenerate"]
    assert generate["required"] == ["base_split_id", "base_split_version", "method", "seed"]
    assert "name" not in generate["properties"]
    assert generate["properties"]["seed"] == {
        "title": "Seed",
        "type": "integer",
        "minimum": 0,
        "maximum": 2**32 - 1,
    }

    def request_model(path: str) -> str:
        operation = paths[path]["post"]["requestBody"]["content"]["application/json"]["schema"]
        return operation["$ref"].rsplit("/", 1)[-1]

    assert request_model("/api/v1/federated-splits/preview") == "FederatedSplitGenerate"

    split = schema["components"]["schemas"]["FederatedSplit"]["properties"]
    assert {
        "id",
        "name",
        "dataset",
        "base_split_id",
        "base_split_version",
        "content_hash",
        "method",
        "seed",
        "client_count",
        "ratio",
        "alpha",
        "revision",
        "counts",
        "payload",
        "created_at",
        "updated_at",
    } <= set(split)
    payload = schema["components"]["schemas"]["FederatedPayload"]["properties"]
    assert set(payload) == {"dataset", "clients", "val", "test"}
    client = schema["components"]["schemas"]["FederatedClient"]["properties"]
    assert set(client) == {"name", "files"}

    preview = schema["components"]["schemas"]["FederatedSplitPreview"]["properties"]
    assert {
        "dataset",
        "base_split_id",
        "base_split_version",
        "content_hash",
        "settings_sha256",
        "method",
        "seed",
        "client_count",
        "ratio",
        "alpha",
        "clients",
        "val_count",
        "test_count",
    } <= set(preview)
    preview_client = schema["components"]["schemas"]["FederatedPreviewClient"]["properties"]
    assert {
        "name",
        "member_count",
        "labelled_count",
        "labels",
    } <= set(preview_client)
    assert set(schema["components"]["schemas"]["LifeLabelRange"]["properties"]) == {
        "minimum",
        "median",
        "maximum",
    }

    members = paths["/api/v1/federated-splits/{split_id}/members"]["get"]
    parameters = {item["name"] for item in members["parameters"]}
    assert {"client", "q", "page", "page_size"} <= parameters
