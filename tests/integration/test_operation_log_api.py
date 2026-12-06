"""Recorded operations: perform each action through the public API and find its log."""

from __future__ import annotations

import json
from dataclasses import replace
from typing import Any

from fastapi.testclient import TestClient

from batteryland.api.app import create_app
from batteryland.db.models import ExperimentRow, SchedulerJobRow
from batteryland.providers.deeplatform.gateway import PROVIDER_COMMIT
from tests.support import register_split

CONFIG = """mate:
  device: auto
datafactory:
  type: BatteryLifeDatasetFactory
  params:
    dataset: demo
"""


def configure_gateway(client: TestClient) -> None:
    gateway = client.app.state.container.training_runs.gateway
    gateway.identity = lambda: PROVIDER_COMMIT
    gateway.validate_structure = lambda value: {"valid": True, "components": []}


def create_experiment(client: TestClient, split: dict[str, Any], name: str) -> dict[str, Any]:
    reference = {"split_id": split["id"], "split_version": split["version"]}
    validation = client.post(
        "/api/v1/training/validation", json={"config_text": CONFIG, **reference}
    )
    assert validation.status_code == 200, validation.text
    validated = validation.json()["data"]
    created = client.post(
        "/api/v1/validated-experiments",
        json={
            "name": name,
            "config_text": CONFIG,
            "split_text": validated["split_text"],
            **reference,
            "receipt": validated["receipt"],
        },
    )
    assert created.status_code == 201, created.text
    return created.json()["data"]


def logs(client: TestClient, **params: Any) -> list[dict[str, Any]]:
    response = client.get("/api/v1/operation-logs", params=params)
    assert response.status_code == 200, response.text
    return response.json()["data"]["items"]


def assert_logged(
    client: TestClient, action: str, *, target_id: str | None = None, **params: Any
) -> dict[str, Any]:
    items = [
        item
        for item in logs(client, **params)
        if item["action"] == action and (target_id is None or item["target_id"] == target_id)
    ]
    assert items, f"No operation log entry for {action}"
    return items[0]


def set_experiment_state(client: TestClient, identity: str, state: str) -> None:
    container = client.app.state.container
    with container.database.unit_of_work() as unit:
        row = unit.session.get(ExperimentRow, identity)
        assert row is not None
        row.state = state
        unit.session.flush()


def set_analysis_state(client: TestClient, identity: str, state: str) -> None:
    container = client.app.state.container
    with container.database.unit_of_work() as unit:
        row = unit.session.get(SchedulerJobRow, identity)
        assert row is not None
        row.state = state
        unit.session.flush()


def test_experiment_actions_are_recorded(settings) -> None:
    configured = replace(settings, validation_secret="audit-secret")
    split = register_split(
        configured,
        "demo",
        ("a.pkl", "b.pkl", "c.pkl"),
        {"train": ("a.pkl",), "val": ("b.pkl",), "test": ("c.pkl",)},
        root_alias="demo",
    )["split"]
    with TestClient(create_app(configured)) as client:
        configure_gateway(client)
        created = create_experiment(client, split, "audited")
        identity = created["id"]
        assert_logged(client, "创建实验", target_id=identity)

        reference = {"split_id": split["id"], "split_version": split["version"]}
        validation = client.post(
            "/api/v1/training/validation", json={"config_text": CONFIG, **reference}
        ).json()["data"]
        updated = client.put(
            f"/api/v1/validated-experiments/{identity}",
            json={
                "expected_revision": created["revision"],
                "name": "edited",
                "config_text": CONFIG,
                "split_text": validation["split_text"],
                **reference,
                "receipt": validation["receipt"],
            },
        )
        assert updated.status_code == 200, updated.text
        assert_logged(client, "编辑实验", target_id=identity)

        assert client.post(f"/api/v1/validated-experiments/{identity}/submit").status_code == 202
        submitted = assert_logged(client, "提交训练", target_id=identity)
        assert submitted["detail"]["device"] == "auto"

        assert client.post(f"/api/v1/validated-experiments/{identity}/stop").status_code == 202
        assert_logged(client, "停止训练", target_id=identity)

        doomed = create_experiment(client, split, "to-delete")
        assert client.delete(f"/api/v1/validated-experiments/{doomed['id']}").status_code == 200
        assert_logged(client, "删除实验", target_id=doomed["id"])


def setup_batteries(client: TestClient) -> tuple[str, list[str]]:
    root = client.app.state.settings.source_roots["demo"]
    for name in "abcd":
        (root / f"{name}.pkl").write_bytes(name.encode())
    resources = client.app.state.container.resources
    source = resources.create_source("demo", "demo")
    resources.import_batteries(source["id"], [{"file_name": f"{name}.pkl"} for name in "abcd"])
    batteries = client.get("/api/v1/batteries").json()["data"]["items"]
    return source["id"], [
        item["id"] for item in sorted(batteries, key=lambda item: item["file_name"])
    ]


def selection(client: TestClient, source_id: str, battery_ids: list[str]) -> list[dict]:
    sources = client.get("/api/v1/data-sources", params={"page_size": 200}).json()["data"]["items"]
    source = next(item for item in sources if item["id"] == source_id)
    return [
        {
            "source_id": source_id,
            "expected_revision": source["revision"],
            "battery_ids": battery_ids,
        }
    ]


def test_dataset_actions_are_recorded(client: TestClient) -> None:
    source, ids = setup_batteries(client)
    body = {
        "name": "audit dataset",
        "source_selections": selection(client, source, ids),
        "method": "manual",
        "partitions": {"train": ids[:2], "val": ids[2:3], "test": ids[3:]},
    }
    created = client.post("/api/v1/splits", json=body)
    assert created.status_code == 201, created.text
    split = created.json()["data"]
    assert_logged(client, "创建数据集", target_id=split["id"])

    updated = client.put(
        f"/api/v1/splits/{split['id']}",
        json=body | {"expected_revision": 1, "name": "audit dataset edited"},
    )
    assert updated.status_code == 200, updated.text
    assert_logged(client, "编辑数据集", target_id=split["id"])

    imported = client.post(
        "/api/v1/splits/import",
        files={
            "file": (
                "split.json",
                json.dumps(
                    {
                        "dataset": "imported audit",
                        "train": ["a.pkl"],
                        "val": ["b.pkl"],
                        "test": ["c.pkl"],
                    }
                ).encode(),
                "application/json",
            )
        },
    )
    assert imported.status_code == 201, imported.text
    assert_logged(client, "导入数据集", target_id=imported.json()["data"]["id"])

    assert client.delete(f"/api/v1/splits/{split['id']}").status_code == 200
    assert_logged(client, "删除数据集", target_id=split["id"])


def test_federated_split_actions_are_recorded(settings) -> None:
    split = register_split(
        settings,
        "federated",
        ("a.pkl", "b.pkl", "c.pkl", "d.pkl"),
        {"train": ("a.pkl", "b.pkl"), "val": ("c.pkl",), "test": ("d.pkl",)},
        root_alias="demo",
    )["split"]
    with TestClient(create_app(settings)) as client:
        created = client.post(
            "/api/v1/federated-splits",
            json={
                "name": "audit federated",
                "base_split_id": split["id"],
                "base_split_version": split["version"],
                "method": "random",
                "client_count": 2,
                "seed": 7,
            },
        )
        assert created.status_code == 201, created.text
        identity = created.json()["data"]["id"]
        assert_logged(client, "创建联邦划分", target_id=identity)

        assert client.delete(f"/api/v1/federated-splits/{identity}").status_code == 200
        assert_logged(client, "删除联邦划分", target_id=identity)


def safetensors_blob(tag: int) -> bytes:
    payload = json.dumps({"tag": tag}, separators=(",", ":")).encode()
    return len(payload).to_bytes(8, "little") + payload


def model_component(client: TestClient) -> str:
    catalog = client.get("/api/v1/components").json()["data"]
    return next(
        item["id"] for item in catalog if item["scope"] == "model" and item["type"] == "cpmlp"
    )


def test_checkpoint_actions_are_recorded(settings) -> None:
    with TestClient(create_app(settings)) as client:
        component_id = model_component(client)
        uploaded = client.post(
            "/api/v1/checkpoints",
            data={"component_id": component_id, "name": "audit weights"},
            files={
                "file": (
                    "weights.safetensors",
                    safetensors_blob(101),
                    "application/octet-stream",
                )
            },
        )
        assert uploaded.status_code == 201, uploaded.text
        identity = uploaded.json()["data"]["id"]
        assert_logged(client, "上传权重", target_id=identity)

        updated = client.patch(f"/api/v1/checkpoints/{identity}", json={"name": "renamed weights"})
        assert updated.status_code == 200, updated.text
        assert_logged(client, "编辑权重", target_id=identity)

        assert client.delete(f"/api/v1/checkpoints/{identity}").status_code == 200
        assert_logged(client, "删除权重", target_id=identity)


def test_component_actions_are_recorded(settings) -> None:
    with TestClient(create_app(settings)) as client:
        disabled = client.patch("/api/v1/components/model/cpmlp", json={"state": "disabled"})
        assert disabled.status_code == 200, disabled.text
        assert_logged(client, "禁用组件", target_id=disabled.json()["data"]["id"])

        enabled = client.patch("/api/v1/components/model/cpmlp", json={"state": "enabled"})
        assert enabled.status_code == 200, enabled.text
        assert_logged(client, "启用组件", target_id=enabled.json()["data"]["id"])

        deleted = client.delete("/api/v1/components/model/cpmlp")
        assert deleted.status_code == 200, deleted.text
        assert_logged(client, "删除组件", target_id=deleted.json()["data"]["id"])

        restored = client.post("/api/v1/components/model/cpmlp/restore")
        assert restored.status_code == 200, restored.text
        assert_logged(client, "恢复组件", target_id=restored.json()["data"]["id"])


def test_analysis_index_start_and_cancel_are_recorded(settings) -> None:
    configured = replace(settings, auto_index_catalog=False)
    with TestClient(create_app(configured)) as client:
        created = client.post("/api/v1/jobs/analysis-index", json={})
        assert created.status_code == 202, created.text
        identity = created.json()["data"]["id"]
        start = assert_logged(client, "启动分析索引", target_id=identity)
        assert start["target_name"] == "建立分析索引"

        cancelled = client.post(f"/api/v1/jobs/analysis-index/{identity}/cancel")
        assert cancelled.status_code == 200, cancelled.text
        assert_logged(client, "取消分析索引", target_id=identity)

        archived = client.post("/api/v1/scheduler/jobs/clear", json={"category": "abnormal"})
        assert archived.status_code == 200, archived.text
        assert archived.json()["data"]["analysis_index"] == 1
        # A cleared terminal index job stays resolvable for its status; the
        # control endpoints keep their terminal-state semantics.
        assert client.post(f"/api/v1/jobs/analysis-index/{identity}/pause").status_code == 409
        assert client.post(f"/api/v1/jobs/analysis-index/{identity}/resume").status_code == 409
        assert client.post(f"/api/v1/jobs/analysis-index/{identity}/cancel").status_code == 200

        rebuilt = client.post("/api/v1/jobs/analysis-index", json={"force": True})
        assert rebuilt.status_code == 202, rebuilt.text
        assert_logged(client, "启动分析索引", target_id=rebuilt.json()["data"]["id"])
        assert (
            client.post(
                f"/api/v1/jobs/analysis-index/{rebuilt.json()['data']['id']}/cancel"
            ).status_code
            == 200
        )


def scheduler_fixture(settings):
    configured = replace(settings, validation_secret="audit-secret", auto_index_catalog=False)
    split = register_split(
        configured,
        "demo",
        ("a.pkl", "b.pkl", "c.pkl"),
        {"train": ("a.pkl",), "val": ("b.pkl",), "test": ("c.pkl",)},
        root_alias="demo",
    )["split"]
    return configured, split


def test_clear_finished_keeps_failed_visible_and_experiments_readable(settings) -> None:
    configured, split = scheduler_fixture(settings)
    with TestClient(create_app(configured)) as client:
        configure_gateway(client)
        succeeded = create_experiment(client, split, "succeeded")
        failed = create_experiment(client, split, "failed")
        queued = create_experiment(client, split, "queued")
        for experiment in (succeeded, failed, queued):
            assert (
                client.post(f"/api/v1/validated-experiments/{experiment['id']}/submit").status_code
                == 202
            )
        set_experiment_state(client, succeeded["id"], "succeeded")
        set_experiment_state(client, failed["id"], "failed")

        index_ok = client.post("/api/v1/jobs/analysis-index", json={}).json()["data"]
        set_analysis_state(client, index_ok["id"], "succeeded")
        index_failed = client.post("/api/v1/jobs/analysis-index", json={}).json()["data"]
        set_analysis_state(client, index_failed["id"], "failed")

        cleared = client.post("/api/v1/scheduler/jobs/clear", json={"category": "finished"})
        assert cleared.status_code == 200, cleared.text
        assert cleared.json()["data"] == {
            "category": "finished",
            "train": 1,
            "analysis_index": 1,
            "total": 2,
        }

        listed = client.get("/api/v1/scheduler/jobs").json()["data"]
        ids = {item["id"] for item in listed}
        assert succeeded["id"] not in ids
        assert index_ok["id"] not in ids
        assert failed["id"] in ids
        assert index_failed["id"] in ids
        assert queued["id"] in ids

        # The experiment itself, its results route and the queue summary are intact.
        stored = client.get(f"/api/v1/validated-experiments/{succeeded['id']}")
        assert stored.status_code == 200
        assert stored.json()["data"]["state"] == "succeeded"
        assert client.get(f"/api/v1/experiments/{succeeded['id']}/results").status_code == 200
        queue = client.get("/api/v1/scheduler/queue").json()["data"]
        assert [item["id"] for item in queue["waiting"]] == [queued["id"]]

        entry = assert_logged(client, "清理任务队列", category="scheduler")
        assert entry["detail"] == {"category": "finished", "train": 1, "analysis_index": 1}
        assert entry["actor"] is None

        again = client.post("/api/v1/scheduler/jobs/clear", json={"category": "finished"})
        assert again.json()["data"] == {
            "category": "finished",
            "train": 0,
            "analysis_index": 0,
            "total": 0,
        }


def test_clear_abnormal_keeps_succeeded_until_it_is_cleared(settings) -> None:
    configured, split = scheduler_fixture(settings)
    with TestClient(create_app(configured)) as client:
        configure_gateway(client)
        succeeded = create_experiment(client, split, "succeeded")
        failed = create_experiment(client, split, "failed")
        for experiment in (succeeded, failed):
            assert (
                client.post(f"/api/v1/validated-experiments/{experiment['id']}/submit").status_code
                == 202
            )
        set_experiment_state(client, succeeded["id"], "succeeded")
        set_experiment_state(client, failed["id"], "failed")

        abnormal = client.post("/api/v1/scheduler/jobs/clear", json={"category": "abnormal"})
        assert abnormal.status_code == 200, abnormal.text
        assert abnormal.json()["data"] == {
            "category": "abnormal",
            "train": 1,
            "analysis_index": 0,
            "total": 1,
        }
        ids = {item["id"] for item in client.get("/api/v1/scheduler/jobs").json()["data"]}
        assert failed["id"] not in ids
        assert succeeded["id"] in ids

        second = client.post("/api/v1/scheduler/jobs/clear", json={"category": "abnormal"})
        assert second.json()["data"] == {
            "category": "abnormal",
            "train": 0,
            "analysis_index": 0,
            "total": 0,
        }

        finished = client.post("/api/v1/scheduler/jobs/clear", json={"category": "finished"})
        assert finished.json()["data"] == {
            "category": "finished",
            "train": 1,
            "analysis_index": 0,
            "total": 1,
        }
        assert client.get(f"/api/v1/validated-experiments/{succeeded['id']}").status_code == 200
        assert succeeded["id"] not in {
            item["id"] for item in client.get("/api/v1/scheduler/jobs").json()["data"]
        }


def test_operation_log_paging_search_and_category_filter(settings) -> None:
    with TestClient(create_app(settings)) as client:
        client.patch("/api/v1/components/model/cpmlp", json={"state": "disabled"})
        client.patch("/api/v1/components/model/cpmlp", json={"state": "enabled"})
        page = client.get("/api/v1/operation-logs", params={"page_size": 1}).json()["data"]
        assert page["total"] == 2
        assert page["page_size"] == 1
        assert len(page["items"]) == 1
        assert page["items"][0]["action"] == "启用组件"

        filtered = client.get("/api/v1/operation-logs", params={"category": "component"}).json()[
            "data"
        ]
        assert filtered["total"] == 2
        assert {item["category"] for item in filtered["items"]} == {"component"}

        searched = client.get("/api/v1/operation-logs", params={"q": "cpmlp"}).json()["data"]
        assert searched["total"] == 2

        meta = client.get("/api/v1/operation-logs/meta").json()["data"]
        labels = {item["value"]: item["label"] for item in meta["categories"]}
        assert labels["component"] == "组件"
