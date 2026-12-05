"""The task registry and provider JSON Schema are part of the training contract."""

from dataclasses import replace

from fastapi.testclient import TestClient

from batteryland.api.app import create_app


def test_training_task_and_config_schema_routes_are_declared(settings):
    schema = create_app(settings).openapi()
    paths = schema["paths"]

    assert {"get"} <= set(paths["/api/v1/training/tasks"])
    assert {"get"} <= set(paths["/api/v1/training/config-schema"])

    task = schema["components"]["schemas"]["TaskDescriptor"]["properties"]
    assert {"type", "kind", "requires_checkpoint", "evaluation_only", "schema"} <= set(task)
    assert task["kind"]["enum"] == ["train", "finetune", "evaluate"]


def test_task_rows_merge_constructor_schema_with_platform_semantics(settings):
    configured = replace(settings, training_python=settings.data_dir / "absent/bin/python")
    with TestClient(create_app(configured, start_monitor=False)) as client:
        service = client.app.state.container.training_runs
        constructor = {"scope": "task", "type": "LPFT", "params": [], "required": ["lp_epochs"]}
        empty = {"scope": "task", "type": "SomeFutureTask", "params": [], "required": []}
        service.gateway.tasks = lambda: [empty, constructor]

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
            },
            {
                "type": "LPFT",
                "kind": "finetune",
                "requires_checkpoint": True,
                "evaluation_only": False,
                "schema": constructor,
            },
        ]


def test_config_schema_route_returns_the_generated_document(settings):
    configured = replace(settings, training_python=settings.data_dir / "absent/bin/python")
    document = {
        "$schema": "http://json-schema.org/draft-07/schema#",
        "title": "Deeplatform 实验配置",
        "definitions": {"component:task": {}},
    }
    with TestClient(create_app(configured, start_monitor=False)) as client:
        service = client.app.state.container.training_runs
        service.gateway.config_schema = lambda: document
        response = client.get("/api/v1/training/config-schema")
        assert response.status_code == 200, response.text
        assert response.json() == {"code": 0, "message": "ok", "data": document}
