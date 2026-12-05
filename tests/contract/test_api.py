import json

from batteryland.api.app import create_app
from batteryland.api.openapi import main


def test_openapi_export_matches_app_contract(capsys, settings):
    main()
    assert json.loads(capsys.readouterr().out) == create_app(settings).openapi()


def test_all_operations_declare_typed_success_and_uniform_errors(settings):
    schema = create_app(settings).openapi()
    operations = [
        operation
        for path in schema["paths"].values()
        for method, operation in path.items()
        if method in {"get", "post", "put", "patch", "delete"}
    ]
    assert len(operations) >= 35
    for path in (
        "/api/v1/training/validation",
        "/api/v1/validated-experiments",
        "/api/v1/validated-experiments/{experiment_id}/status",
        "/api/v1/validated-experiments/{experiment_id}/members",
        "/api/v1/validated-experiments/{experiment_id}/stop",
        "/api/v1/splits/import/preview",
        "/api/v1/scheduler/queue",
        "/api/v1/scheduler/resources",
        "/api/v1/experiments/{experiment_id}/results",
    ):
        assert path in schema["paths"]
    for path in (
        "/api/v1/capabilities",
        "/api/v1/worker/claims",
        "/api/v1/queue/submissions",
        "/api/v1/queue/dispatch",
        "/api/v1/templates",
        "/api/v1/data-sources/{source_id}/import",
    ):
        assert path not in schema["paths"]
    for operation in operations:
        validation_media = operation["responses"]["422"]["content"]
        assert validation_media
        assert all(
            response["schema"]["$ref"].endswith("/ErrorEnvelope")
            for response in validation_media.values()
        )
        success = next(
            response
            for status, response in operation["responses"].items()
            if status.startswith("2")
        )
        assert success.get("content"), operation["operationId"]

    def check(value):
        if isinstance(value, dict):
            if "$ref" in value:
                target = schema
                for key in value["$ref"].removeprefix("#/").split("/"):
                    target = target[key]
            for child in value.values():
                check(child)
        elif isinstance(value, list):
            for child in value:
                check(child)

    check(schema)


def test_data_source_list_exposes_registered_battery_count(settings):
    schema = create_app(settings).openapi()

    assert "battery_count" in schema["components"]["schemas"]["DataSource"]["properties"]
    split_write = schema["components"]["schemas"]["SplitWrite"]["properties"]
    source_selection = schema["components"]["schemas"]["SplitSourceSelection"]["properties"]
    assert "source_selections" in split_write
    assert "include_all" in source_selection
    assert "expected_revision" in source_selection
    assert "sources" in schema["components"]["schemas"]["Split"]["properties"]
    assert "post" in schema["paths"]["/api/v1/splits/preview"]
    assert "statistics" in schema["components"]["schemas"]["Split"]["properties"]


def test_dataset_roots_expose_the_optional_descriptor(client, settings):
    root = settings.source_roots["demo"]
    (root / "labels").mkdir()
    (root / "batteryland.datasets.json").write_text(
        json.dumps(
            {
                "schema": 1,
                "name": "Demo root",
                "description": "Processed cells",
                "owner": "admin",
                "version": "1",
                "labels": "labels",
                "datasets": {"CALCE": {"description": "Main", "category": "benchmark"}},
            }
        ),
        encoding="utf-8",
    )

    response = client.get("/api/v1/dataset-roots")

    assert response.status_code == 200
    items = response.json()["data"]
    assert [item["root_alias"] for item in items] == ["demo", "other"]
    entry = items[0]
    assert entry["path"] == str(root)
    assert entry["availability"] == "available"
    descriptor = entry["descriptor"]
    assert descriptor["present"] is True
    assert descriptor["schema_version"] == 1
    assert descriptor["name"] == "Demo root"
    assert descriptor["owner"] == "admin"
    assert descriptor["version"] == "1"
    assert descriptor["datasets"] == [
        {"name": "CALCE", "description": "Main", "category": "benchmark"}
    ]
    assert descriptor["issues"] == []
    # The unrelated root has no descriptor and keeps the defaults.
    assert items[1]["descriptor"]["present"] is False
    assert items[1]["descriptor"]["issues"] == []


def test_dataset_roots_report_issues_without_failing_the_request(client, settings):
    root = settings.source_roots["demo"]
    (root / "batteryland.datasets.json").write_text("{broken", encoding="utf-8")

    response = client.get("/api/v1/dataset-roots")

    assert response.status_code == 200
    descriptor = response.json()["data"][0]["descriptor"]
    assert descriptor["present"] is True
    assert [issue["code"] for issue in descriptor["issues"]] == ["invalid_json"]


def test_health_is_reachable_at_the_site_root(client):
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {
        "code": 0,
        "message": "ok",
        "data": {"service": "data", "status": "ready"},
    }
    assert client.get("/api/v1/health").json() == response.json()
    # The alias serves probes; the public contract stays under /api/v1.
    assert "/health" not in client.get("/openapi.json").json()["paths"]


def test_analysis_performance_parameters_and_metadata_are_documented(settings):
    schema = create_app(settings).openapi()
    cycles = schema["paths"]["/api/v1/batteries/{battery_id}/cycles"]["get"]
    cycle_parameters = {item["name"]: item for item in cycles["parameters"]}
    cycle_max = cycle_parameters["max_points"]
    cycle_integer = next(
        item for item in cycle_max["schema"]["anyOf"] if item.get("type") == "integer"
    )
    assert cycle_integer["minimum"] == 2
    assert cycle_integer["maximum"] == 100000
    assert cycle_max["required"] is False
    cycle_page = schema["components"]["schemas"]["CyclePage"]["properties"]
    assert {
        "max_points",
        "downsampled",
        "original_count",
        "returned_count",
    } <= set(cycle_page)

    for method in ("get", "post"):
        operation = schema["paths"]["/api/v1/batteries/trajectories"][method]
        parameters = {item["name"]: item for item in operation["parameters"]}
        max_points = parameters["max_points"]
        integer = next(
            item for item in max_points["schema"]["anyOf"] if item.get("type") == "integer"
        )
        assert integer["minimum"] == 2
        assert max_points["required"] is False
    trajectory_item = schema["components"]["schemas"]["TrajectoryItem"]["properties"]
    counts = schema["components"]["schemas"]["PointCounts"]["properties"]
    assert "point_counts" in trajectory_item
    assert {
        "max_points",
        "downsampled",
        "original_count",
        "returned_count",
    } <= set(counts)
    assert "max_points" in schema["components"]["schemas"]["TrajectoryPage"]["properties"]
