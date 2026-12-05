"""Component lifecycle routes and record fields are part of the OpenAPI contract."""

from batteryland.api.app import create_app


def test_component_lifecycle_routes_and_shapes_are_declared(settings):
    schema = create_app(settings).openapi()
    paths = schema["paths"]

    assert {"get"} <= set(paths["/api/v1/components"])
    assert {"post"} <= set(paths["/api/v1/components/uploads"])
    item = paths["/api/v1/components/{scope}/{type}"]
    assert {"patch", "delete", "put"} <= set(item)
    assert {"get"} <= set(paths["/api/v1/components/{scope}/{type}/schema"])
    assert {"get"} <= set(paths["/api/v1/components/{scope}/{type}/source"])
    assert {"post"} <= set(paths["/api/v1/components/{scope}/{type}/restore"])

    record = schema["components"]["schemas"]["Component"]["properties"]
    assert {
        "id",
        "provider_commit",
        "scope",
        "type",
        "source_hash",
        "origin",
        "state",
        "referenced_by",
        "resource_ref",
        "schema",
    } <= set(record)

    source = schema["components"]["schemas"]["ComponentSource"]["properties"]
    assert {"scope", "type", "origin", "state", "file_name", "source", "source_hash"} <= set(source)

    state = schema["components"]["schemas"]["ComponentState"]["properties"]
    assert state["state"]["enum"] == ["enabled", "disabled"]

    detail = schema["components"]["schemas"]["LimitationDetail"]["properties"]
    assert {"code", "message", "scope", "type"} <= set(detail)
    validation = schema["components"]["schemas"]["ValidationResult"]["properties"]
    assert {"limitations", "limitation_details"} <= set(validation)
