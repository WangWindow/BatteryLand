"""Recorded analysis history through the public routes."""

from __future__ import annotations

import hashlib
import threading
import time
from dataclasses import replace
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from batteryland.common.errors import DomainError
from batteryland.datasets.batteries import contract
from batteryland.db.models import SchedulerJobRow
from tests.app_support import api_client
from tests.support import example_cycle, write_battery_cell


class GateRunner:
    """Block index work until the test releases it, then finish successfully."""

    def __init__(self) -> None:
        self.started = threading.Event()
        self.release = threading.Event()

    def run(self, request: dict[str, Any]) -> dict[str, Any]:
        self.started.set()
        if not self.release.wait(30):
            raise TimeoutError("test never released the fake worker")
        path = Path(request["path"])
        return {
            "content_sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "schema_version": contract.SCHEMA_VERSION,
            "cycles": {"number": []},
            "metadata": {},
            "trajectory": {},
            "cycle_count": 0,
        }

    def stop(self) -> None:
        self.release.set()


def analysis_settings(settings, tmp_path: Path):
    provider = tmp_path / "provider"
    (provider / "datasets" / "batteryLife" / "Life labels").mkdir(parents=True)
    return replace(
        settings,
        provider_root=provider,
        analysis_wait_seconds=2.0,
        auto_index_catalog=False,
    )


def register_batteries(client: TestClient) -> str:
    root = client.app.state.settings.source_roots["demo"]
    write_battery_cell(root / "MICH" / "a.pkl", cycles=[example_cycle(1)])
    write_battery_cell(root / "CALB" / "b.pkl", cycles=[example_cycle(1)])
    container = client.app.state.container
    source = container.resources.create_source("demo", "demo")
    container.resources.import_batteries(
        source["id"],
        [
            {"file_name": "a.pkl", "relative_key": "MICH/a.pkl"},
            {"file_name": "b.pkl", "relative_key": "CALB/b.pkl"},
        ],
    )
    return source["id"]


def test_index_job_creates_a_run_with_progress_and_a_terminal_summary(
    settings, tmp_path: Path
) -> None:
    with api_client(analysis_settings(settings, tmp_path)) as client:
        register_batteries(client)
        runner = GateRunner()
        container = client.app.state.container
        container.battery_analysis.runner = runner
        created = client.post("/api/v1/jobs/analysis-index", json={})
        assert created.status_code == 202, created.text
        job_id = created.json()["data"]["id"]

        listed = client.get("/api/v1/analysis-runs").json()["data"]
        assert listed["total"] == 1
        run = listed["items"][0]
        assert run["kind"] == "battery_index"
        assert run["title"] == "分析索引"
        assert run["state"] == "queued"
        assert run["scheduler_job_id"] == job_id
        assert "result" not in run
        run_id = run["id"]
        assert client.get(f"/api/v1/analysis-runs/{run_id}").json()["data"]["result"] is None

        deadline = time.monotonic() + 15
        running = None
        while time.monotonic() < deadline:
            container.scheduler.tick()
            running = client.get(f"/api/v1/analysis-runs/{run_id}").json()["data"]
            if running["state"] == "running" and running["progress_total"] == 2:
                break
            time.sleep(0.02)
        assert runner.started.wait(5)
        assert running is not None
        assert running["state"] == "running", running
        assert (running["progress_done"], running["progress_total"]) == (0, 2)
        assert running["progress_unit"] == "块电池"
        assert running["summary"] == "已分析 0 / 2 块电池"

        runner.release.set()
        deadline = time.monotonic() + 20
        finished = None
        while time.monotonic() < deadline:
            container.scheduler.tick()
            finished = client.get(f"/api/v1/analysis-runs/{run_id}").json()["data"]
            if finished["state"] in {"succeeded", "failed", "cancelled"}:
                break
            time.sleep(0.02)
        assert finished is not None
        assert finished["state"] == "succeeded", finished
        assert (finished["progress_done"], finished["progress_total"]) == (2, 2)
        assert finished["finished_at"]
        assert finished["summary"] == "分析索引完成：已分析 2 / 2 块电池"
        assert finished["result"]["coverage"] == {
            "analyzed": 2,
            "failed": 0,
            "pending": 0,
            "total": 2,
        }
        assert [item["name"] for item in finished["result"]["sources"]] == ["demo"]

        filtered = client.get(
            "/api/v1/analysis-runs",
            params={"kind": "battery_index", "state": "succeeded", "q": "分析索引"},
        ).json()["data"]
        assert filtered["total"] == 1
        assert filtered["items"][0]["id"] == run_id

        scheduler_logs = client.get(
            "/api/v1/operation-logs", params={"category": "scheduler"}
        ).json()["data"]["items"]
        assert [item["action"] for item in scheduler_logs] == ["启动分析索引"]
        analysis_logs = client.get(
            "/api/v1/operation-logs", params={"category": "analysis"}
        ).json()["data"]
        assert analysis_logs["total"] == 0


def test_startup_sweep_pauses_the_linked_run(settings, tmp_path: Path) -> None:
    configured = analysis_settings(settings, tmp_path)
    with api_client(configured) as client:
        register_batteries(client)
        created = client.post("/api/v1/jobs/analysis-index", json={})
        job_id = created.json()["data"]["id"]
        run_id = client.get("/api/v1/analysis-runs").json()["data"]["items"][0]["id"]
        container = client.app.state.container
        with container.database.unit_of_work() as unit:
            job = unit.session.get(SchedulerJobRow, job_id)
            assert job is not None
            job.state = "running"
            job.started_at = "2026-01-01T00:00:00+00:00"

    with api_client(configured) as client:
        run = client.get(f"/api/v1/analysis-runs/{run_id}").json()["data"]
        assert run["state"] == "paused"
        assert "restart" in (run["error"] or "").lower()


def source_pair(client: TestClient) -> tuple[str, str]:
    resources = client.app.state.container.resources
    return (
        resources.create_source("源数据集", "demo")["id"],
        resources.create_source("目标数据集", "other")["id"],
    )


def result_payload(feature_count: int) -> dict[str, Any]:
    return {
        "summary": {
            "source_count": 1,
            "target_count": 1,
            "feature_count": feature_count,
            "sample_count": 10,
            "sample_unit": "循环",
        },
        "representation": {"feature_space": "physical", "model": None},
        "datasets": [],
        "features": [
            {"name": f"feature_{index}", "group": "voltage"} for index in range(feature_count)
        ],
        "dropped_features": [],
        "pca": {"points": [], "explained_variance": [], "loadings": {}},
        "shift": [],
        "pairwise": [],
    }


def test_domain_shift_analysis_is_recorded_rerun_and_archived(
    client: TestClient, monkeypatch
) -> None:
    source_id, target_id = source_pair(client)
    results = [result_payload(4), result_payload(5)]

    def analyze(request: dict[str, Any]) -> dict[str, Any]:
        assert request["source_ids"] == [source_id]
        assert request["target_ids"] == [target_id]
        return results.pop(0)

    monkeypatch.setattr(client.app.state.container.domain_shift, "analyze", analyze)
    response = client.post(
        "/api/v1/domain-shift/analysis",
        json={"source_ids": [source_id], "target_ids": [target_id]},
    )
    assert response.status_code == 200, response.text
    payload = response.json()["data"]
    run_id = payload["analysis_run_id"]
    assert payload["summary"]["feature_count"] == 4

    detail = client.get(f"/api/v1/analysis-runs/{run_id}").json()["data"]
    assert detail["kind"] == "domain_shift"
    assert detail["title"] == "源数据集 → 目标数据集"
    assert detail["state"] == "succeeded"
    assert detail["summary"] == "源域 1 个数据集，目标域 1 个数据集，4 个特征，10 个循环"
    assert detail["result"]["shift"] == []
    assert detail["params"]["source_ids"] == [source_id]
    assert detail["progress_total"] == 0

    listed = client.get("/api/v1/analysis-runs", params={"q": "源数据集"}).json()["data"]
    assert listed["total"] == 1
    assert "result" not in listed["items"][0]
    assert listed["items"][0]["id"] == run_id
    assert (
        client.get("/api/v1/analysis-runs", params={"state": "failed"}).json()["data"]["total"] == 0
    )

    meta = client.get("/api/v1/analysis-runs/meta").json()["data"]
    assert {item["value"]: item["label"] for item in meta["kinds"]} == {
        "battery_index": "分析索引",
        "domain_shift": "域差异分析",
    }
    assert {item["value"]: item["label"] for item in meta["states"]}["succeeded"] == "已完成"

    analysis_logs = client.get("/api/v1/operation-logs", params={"category": "analysis"}).json()[
        "data"
    ]["items"]
    assert [(item["action"], item["target_id"]) for item in analysis_logs] == [
        ("运行域差异分析", run_id)
    ]
    categories = client.get("/api/v1/operation-logs/meta").json()["data"]["categories"]
    assert {item["value"]: item["label"] for item in categories}["analysis"] == "分析"

    rerun = client.post(f"/api/v1/analysis-runs/{run_id}/rerun")
    assert rerun.status_code == 200, rerun.text
    rerun_data = rerun.json()["data"]
    assert rerun_data["id"] != run_id
    assert rerun_data["state"] == "succeeded"
    assert rerun_data["result"]["summary"]["feature_count"] == 5
    assert client.get(f"/api/v1/analysis-runs/{run_id}").status_code == 200

    analysis_logs = client.get("/api/v1/operation-logs", params={"category": "analysis"}).json()[
        "data"
    ]["items"]
    assert analysis_logs[0]["action"] == "重新运行分析"
    assert analysis_logs[0]["target_id"] == rerun_data["id"]

    archived = client.delete(f"/api/v1/analysis-runs/{run_id}")
    assert archived.status_code == 200, archived.text
    assert archived.json()["data"]["id"] == run_id
    assert archived.json()["data"]["archived_at"]
    assert client.get(f"/api/v1/analysis-runs/{run_id}").status_code == 404
    remaining = client.get("/api/v1/analysis-runs").json()["data"]
    assert [item["id"] for item in remaining["items"]] == [rerun_data["id"]]
    analysis_logs = client.get("/api/v1/operation-logs", params={"category": "analysis"}).json()[
        "data"
    ]["items"]
    assert analysis_logs[0]["action"] == "删除分析记录"
    assert analysis_logs[0]["target_id"] == run_id


def test_a_failing_domain_analysis_records_failure_and_rerun_returns_it(
    client: TestClient, monkeypatch
) -> None:
    source_id, target_id = source_pair(client)
    calls = 0

    def analyze(request: dict[str, Any]) -> dict[str, Any]:
        nonlocal calls
        calls += 1
        raise DomainError("invalid_input", "可用特征少于 2 个")

    monkeypatch.setattr(client.app.state.container.domain_shift, "analyze", analyze)
    body = {"source_ids": [source_id], "target_ids": [target_id]}
    failed = client.post("/api/v1/domain-shift/analysis", json=body)
    assert failed.status_code == 422
    assert failed.json()["data"]["error"] == "invalid_input"
    assert calls == 1

    listed = client.get("/api/v1/analysis-runs", params={"state": "failed"}).json()["data"]
    assert listed["total"] == 1
    original = listed["items"][0]
    assert original["title"] == "源数据集 → 目标数据集"
    assert "可用特征少于 2 个" in original["error"]
    assert "result" not in original

    logs = client.get("/api/v1/operation-logs", params={"category": "analysis"}).json()["data"][
        "items"
    ]
    assert [item["action"] for item in logs] == []

    rerun = client.post(f"/api/v1/analysis-runs/{original['id']}/rerun")
    assert rerun.status_code == 200, rerun.text
    rerun_data = rerun.json()["data"]
    assert rerun_data["id"] != original["id"]
    assert rerun_data["state"] == "failed"
    assert rerun_data["result"] is None
    assert "可用特征少于 2 个" in rerun_data["error"]
    assert calls == 2

    logs = client.get("/api/v1/operation-logs", params={"category": "analysis"}).json()["data"][
        "items"
    ]
    assert [(item["action"], item["target_id"]) for item in logs] == [
        ("重新运行分析", rerun_data["id"])
    ]


def test_analysis_run_detail_and_archive_are_not_found_when_missing(client: TestClient) -> None:
    assert client.get("/api/v1/analysis-runs/does-not-exist").status_code == 404
    assert client.post("/api/v1/analysis-runs/does-not-exist/rerun").status_code == 404
    assert client.delete("/api/v1/analysis-runs/does-not-exist").status_code == 404
    assert client.get("/api/v1/analysis-runs", params={"kind": "unknown"}).status_code == 422


def test_a_backfilled_index_record_is_listed_and_opens_with_its_summary(
    client: TestClient,
) -> None:
    coverage = {"analyzed": 2, "failed": 1, "pending": 1, "total": 4}
    sources = [
        {
            "source_id": "source",
            "name": "demo",
            "total": 4,
            "analyzed": 2,
            "failed": 1,
            "pending": 1,
        }
    ]
    with client.app.state.container.database.unit_of_work() as unit:
        created = unit.analysis_runs.create(
            kind="battery_index",
            title="分析索引（补录）",
            state="succeeded",
            params={"source_ids": None, "force": False, "backfilled": True},
            progress_done=2,
            progress_total=4,
            progress_unit="块电池",
            summary="分析索引完成：已分析 2 / 4 块电池",
            result={"coverage": coverage, "sources": sources, "job": {"total": 4, "done": 2}},
            started_at="2026-12-05T02:19:38.510061+00:00",
            finished_at="2026-12-05T02:59:31.401959+00:00",
        )

    listed = client.get("/api/v1/analysis-runs").json()["data"]
    assert listed["total"] == 1
    item = listed["items"][0]
    assert item["id"] == created["id"]
    assert item["kind"] == "battery_index"
    assert item["title"] == "分析索引（补录）"
    assert item["state"] == "succeeded"
    assert item["progress_done"] == 2
    assert item["progress_total"] == 4
    assert item["progress_unit"] == "块电池"
    assert item["summary"] == "分析索引完成：已分析 2 / 4 块电池"
    assert item["scheduler_job_id"] is None
    assert item["created_at"]
    assert "result" not in item

    detail = client.get(f"/api/v1/analysis-runs/{created['id']}").json()["data"]
    assert detail["params"] == {"source_ids": None, "force": False, "backfilled": True}
    assert detail["started_at"] == "2026-12-05T02:19:38.510061+00:00"
    assert detail["finished_at"] == "2026-12-05T02:59:31.401959+00:00"
    assert detail["result"] == {
        "coverage": coverage,
        "sources": sources,
        "job": {"total": 4, "done": 2},
    }
