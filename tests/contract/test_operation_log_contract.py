"""Contract shapes for the operation log and the queue cleanup endpoint."""

from batteryland.api.app import create_app


def resolve(schema: dict, value: dict) -> dict:
    reference = value.get("$ref")
    if reference is None:
        return value
    target = schema
    for key in reference.removeprefix("#/").split("/"):
        target = target[key]
    return resolve(schema, target)


def test_operation_log_routes_and_shapes(settings) -> None:
    schema = create_app(settings).openapi()

    assert schema["paths"]["/api/v1/operation-logs"]["get"]
    assert schema["paths"]["/api/v1/operation-logs/meta"]["get"]
    assert schema["paths"]["/api/v1/scheduler/jobs/clear"]["post"]

    entry = schema["components"]["schemas"]["OperationLogEntry"]
    assert set(entry["properties"]) == {
        "id",
        "created_at",
        "category",
        "action",
        "target_kind",
        "target_id",
        "target_name",
        "summary",
        "detail",
        "actor",
    }
    assert entry["additionalProperties"] is False
    assert set(entry["required"]) == set(entry["properties"])

    meta = schema["components"]["schemas"]["OperationLogMeta"]
    assert meta["required"] == ["categories"]
    category = schema["components"]["schemas"]["OperationCategory"]
    assert set(category["properties"]) == {"value", "label"}

    listing = schema["paths"]["/api/v1/operation-logs"]["get"]
    parameters = {item["name"]: item for item in listing["parameters"]}
    assert {"q", "category", "page", "page_size"} <= set(parameters)
    page = resolve(schema, listing["responses"]["200"]["content"]["application/json"]["schema"])
    page_schema = resolve(schema, page["properties"]["data"])
    assert {"items", "total", "page", "page_size"} == set(page_schema["properties"])

    meta_response = resolve(
        schema,
        schema["paths"]["/api/v1/operation-logs/meta"]["get"]["responses"]["200"]["content"][
            "application/json"
        ]["schema"],
    )
    assert meta_response["properties"]["data"]["$ref"].endswith("/OperationLogMeta")


def test_clear_jobs_request_and_response(settings) -> None:
    schema = create_app(settings).openapi()

    request = schema["components"]["schemas"]["ClearJobsRequest"]
    assert request["properties"]["category"]["enum"] == ["finished", "abnormal"]
    assert request["additionalProperties"] is False

    result = schema["components"]["schemas"]["ClearJobsResult"]
    assert set(result["properties"]) == {"category", "train", "analysis_index", "total"}
    assert set(result["required"]) == set(result["properties"])

    response = resolve(
        schema,
        schema["paths"]["/api/v1/scheduler/jobs/clear"]["post"]["responses"]["200"]["content"][
            "application/json"
        ]["schema"],
    )
    assert response["properties"]["data"]["$ref"].endswith("/ClearJobsResult")
