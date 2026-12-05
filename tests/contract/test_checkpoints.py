"""The checkpoint management API is fully typed in the OpenAPI contract."""

from batteryland.api.app import create_app


def test_checkpoint_routes_and_response_shapes_are_declared(settings):
    schema = create_app(settings).openapi()

    assert "/api/v1/checkpoints" in schema["paths"]
    assert {"get", "post"} <= set(schema["paths"]["/api/v1/checkpoints"])
    detail = schema["paths"]["/api/v1/checkpoints/{checkpoint_id}"]
    assert {"get", "patch", "delete"} <= set(detail)
    files = schema["paths"]["/api/v1/checkpoints/{checkpoint_id}/files/{role}"]["get"]
    role = next(parameter for parameter in files["parameters"] if parameter["name"] == "role")
    assert set(role["schema"]["enum"]) == {
        "weights",
        "label_scaler",
        "life_class_scaler",
    }

    bundle = schema["components"]["schemas"]["CheckpointBundle"]["properties"]
    assert {
        "id",
        "name",
        "description",
        "origin",
        "source_experiment_id",
        "created_at",
        "component",
        "model",
        "files",
        "experiments",
        "weights_sha256",
        "size",
    } <= set(bundle)
    file_schema = schema["components"]["schemas"]["CheckpointFile"]["properties"]
    assert set(file_schema) == {"role", "name", "sha256", "size"}
    update = schema["components"]["schemas"]["CheckpointUpdate"]["properties"]
    assert set(update) == {"name", "description"}

    upload = schema["paths"]["/api/v1/checkpoints"]["post"]
    assert upload["requestBody"]["content"]
    assert upload["responses"]["201"]["content"]["application/json"]["schema"]["$ref"].endswith(
        "/Envelope_CheckpointBundle_"
    )
