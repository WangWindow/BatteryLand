"""The task registry and provider JSON Schema are part of the training contract."""

from dataclasses import replace

from batteryland.api.app import create_app
from tests.app_support import api_client


def test_training_task_and_config_schema_routes_are_declared(settings):
    schema = create_app(settings).openapi()
    paths = schema["paths"]

    assert {"get"} <= set(paths["/api/v1/training/tasks"])
    assert {"get"} <= set(paths["/api/v1/training/config-schema"])

    task = schema["components"]["schemas"]["TaskDescriptor"]["properties"]
    assert {
        "type",
        "kind",
        "requires_checkpoint",
        "evaluation_only",
        "schema",
        "federated",
        "envelope",
    } <= set(task)
    assert task["kind"]["enum"] == ["train", "finetune", "evaluate", "federated"]


def test_task_rows_merge_constructor_schema_with_platform_semantics(settings):
    configured = replace(settings, training_python=settings.data_dir / "absent/bin/python")
    with api_client(configured, start_monitor=False) as client:
        service = client.app.state.container.training_runs
        constructor = {"scope": "task", "type": "LPFT", "params": [], "required": ["lp_epochs"]}
        empty = {"scope": "task", "type": "SomeFutureTask", "params": [], "required": []}
        service.gateway.tasks = lambda: [empty, constructor]
        service.gateway.federated_support = lambda: None

        response = client.get("/api/v1/training/tasks")
        assert response.status_code == 200, response.text
        data = response.json()["data"]
        assert data == [
            {
                "type": "SomeFutureTask",
                "kind": "train",
                "requires_checkpoint": False,
                "evaluation_only": False,
                "schema": empty,
                "federated": None,
                "envelope": None,
            },
            {
                "type": "LPFT",
                "kind": "finetune",
                "requires_checkpoint": True,
                "evaluation_only": False,
                "schema": constructor,
                "federated": None,
                "envelope": None,
            },
        ]


def test_federated_reference_and_round_progress_are_part_of_the_contract(settings):
    schema = create_app(settings).openapi()
    schemas = schema["components"]["schemas"]

    request = schemas["ValidationRequest"]["properties"]
    assert {"split_id", "split_version", "checkpoint_id"} <= set(request)
    assert "federated_split_id" not in request
    assert "federated" in schemas["ValidationResult"]["properties"]
    assert "federated_split_id" not in schemas["ValidationResult"]["properties"]
    write = schemas["ValidatedExperimentWrite"]["properties"]
    assert "federated_split_id" not in write
    assert "federated" not in write
    assert "federated" in schemas["ValidatedExperiment"]["properties"]
    assert "federated_split_id" not in schemas["ValidatedExperiment"]["properties"]
    assert "federated_split_id" not in schemas["ExperimentSummary"]["properties"]
    assert "federated" in schemas["TaskDescriptor"]["properties"]
    assert "unit" in schemas["JobProgress"]["properties"]


def test_federated_task_describes_its_strategies_and_parameter_schema(settings):
    configured = replace(settings, training_python=settings.data_dir / "absent/bin/python")
    with api_client(configured, start_monitor=False) as client:
        service = client.app.state.container.training_runs
        service.gateway.tasks = lambda: []

        data = client.get("/api/v1/training/tasks").json()["data"]

        assert len(data) == 1
        task = data[0]
        assert task["type"] == "BatteryLifeFederated"
        assert task["kind"] == "federated"
        assert task["requires_checkpoint"] is False
        assert task["evaluation_only"] is False
        assert task["schema"]["type"] == "object"
        assert task["schema"]["properties"] == {}
        assert task["schema"]["additionalProperties"] is False
        federated = task["envelope"]["properties"]["federated"]
        assert federated["title"] == "服务端房间设置"
        assert federated["required"] == [
            "expected_clients",
            "rounds",
            "local_epochs",
            "strategy",
        ]
        assert set(task["envelope"]["properties"]) == {
            "name",
            "split",
            "federated",
            "checkpoint",
        }
        assert task["federated"]["runner"] == "deeplatform/federated-runner/v1"
        strategies = {item["name"]: item for item in task["federated"]["strategies"]}
        assert set(strategies) == {"fedavg", "fedprox", "fedopt", "scaffold"}
        assert strategies["fedprox"]["parameters"]["required"] == ["mu"]
        assert strategies["fedprox"]["parameters"]["properties"]["mu"]["minimum"] == 0
        assert (
            strategies["fedopt"]["parameters"]["properties"]["server_lr"]["exclusiveMinimum"] == 0
        )
        assert (
            strategies["scaffold"]["parameters"]["properties"]["scaffold_server_lr"][
                "exclusiveMinimum"
            ]
            == 0
        )


def test_config_schema_route_returns_the_generated_document(settings):
    configured = replace(settings, training_python=settings.data_dir / "absent/bin/python")
    document = {
        "$schema": "http://json-schema.org/draft-07/schema#",
        "title": "Deeplatform 实验配置",
        "definitions": {"component:task": {}},
    }
    with api_client(configured, start_monitor=False) as client:
        service = client.app.state.container.training_runs
        service.gateway.config_schema = lambda: document
        response = client.get("/api/v1/training/config-schema")
        assert response.status_code == 200, response.text
        assert response.json() == {"code": 0, "message": "ok", "data": document}
