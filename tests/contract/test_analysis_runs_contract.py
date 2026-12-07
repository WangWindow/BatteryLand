"""Contract shapes for recorded analysis runs."""

from batteryland.api.app import create_app


def resolve(schema: dict, value: dict) -> dict:
    reference = value.get("$ref")
    if reference is None:
        return value
    target = schema
    for key in reference.removeprefix("#/").split("/"):
        target = target[key]
    return resolve(schema, target)


def test_analysis_run_routes_and_shapes(settings) -> None:
    schema = create_app(settings).openapi()

    listing = schema["paths"]["/api/v1/analysis-runs"]["get"]
    assert schema["paths"]["/api/v1/analysis-runs/meta"]["get"]
    assert schema["paths"]["/api/v1/analysis-runs/{run_id}"]["get"]
    assert schema["paths"]["/api/v1/analysis-runs/{run_id}/rerun"]["post"]
    assert schema["paths"]["/api/v1/analysis-runs/{run_id}"]["delete"]

    parameters = {item["name"]: item for item in listing["parameters"]}
    assert {"q", "kind", "state", "page", "page_size"} <= set(parameters)
    assert parameters["kind"]["schema"]["anyOf"][0]["enum"] == [
        "battery_index",
        "domain_shift",
    ]
    assert parameters["state"]["schema"]["anyOf"][0]["enum"] == [
        "queued",
        "running",
        "paused",
        "succeeded",
        "failed",
        "cancelled",
    ]

    run = schema["components"]["schemas"]["AnalysisRun"]
    assert set(run["properties"]) == {
        "id",
        "kind",
        "title",
        "state",
        "progress_done",
        "progress_total",
        "progress_unit",
        "params",
        "summary",
        "error",
        "scheduler_job_id",
        "created_at",
        "started_at",
        "finished_at",
        "archived_at",
    }
    assert run["additionalProperties"] is False
    assert set(run["required"]) == set(run["properties"])

    detail = schema["components"]["schemas"]["AnalysisRunDetail"]
    assert set(detail["properties"]) == set(run["properties"]) | {"result"}
    assert set(detail["required"]) == set(detail["properties"])

    page = resolve(schema, listing["responses"]["200"]["content"]["application/json"]["schema"])
    page_schema = resolve(schema, page["properties"]["data"])
    assert {"items", "total", "page", "page_size"} == set(page_schema["properties"])
    assert page_schema["properties"]["items"]["items"]["$ref"].endswith("/AnalysisRun")

    detail_response = resolve(
        schema,
        schema["paths"]["/api/v1/analysis-runs/{run_id}"]["get"]["responses"]["200"]["content"][
            "application/json"
        ]["schema"],
    )
    assert detail_response["properties"]["data"]["$ref"].endswith("/AnalysisRunDetail")

    rerun_response = resolve(
        schema,
        schema["paths"]["/api/v1/analysis-runs/{run_id}/rerun"]["post"]["responses"]["200"][
            "content"
        ]["application/json"]["schema"],
    )
    assert rerun_response["properties"]["data"]["$ref"].endswith("/AnalysisRunDetail")


def test_analysis_run_meta_and_archive_shapes(settings) -> None:
    schema = create_app(settings).openapi()

    option = schema["components"]["schemas"]["AnalysisRunOption"]
    assert set(option["properties"]) == {"value", "label"}
    assert set(option["required"]) == {"value", "label"}

    meta = schema["components"]["schemas"]["AnalysisRunMeta"]
    assert set(meta["properties"]) == {"kinds", "states"}
    assert set(meta["required"]) == {"kinds", "states"}

    archive = schema["components"]["schemas"]["AnalysisRunArchive"]
    assert set(archive["properties"]) == {"id", "archived_at"}
    assert set(archive["required"]) == {"id", "archived_at"}

    response = resolve(
        schema,
        schema["paths"]["/api/v1/analysis-runs/{run_id}"]["delete"]["responses"]["200"]["content"][
            "application/json"
        ]["schema"],
    )
    assert response["properties"]["data"]["$ref"].endswith("/AnalysisRunArchive")
