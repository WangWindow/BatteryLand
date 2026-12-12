"""Analysis-run storage, lifecycle mapping and rerun selection."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from sqlalchemy import event

from batteryland.analysis.runs.service import AnalysisRunService
from batteryland.common.errors import DomainError
from batteryland.common.time import utc_now
from batteryland.datasets.batteries import contract
from batteryland.db.database import Database
from batteryland.db.models import (
    AnalysisRunRow,
    BatteryAnalysisRow,
    BatteryAnalysisStatusRow,
    SchedulerJobRow,
)
from tests.app_support import open_database


def database(tmp_path: Path) -> Database:
    instance = open_database(tmp_path / "platform.sqlite")
    return instance


def test_repository_pages_filters_searches_and_archives(tmp_path: Path) -> None:
    db = database(tmp_path)
    with db.unit_of_work() as unit:
        first = unit.analysis_runs.create(
            kind="domain_shift",
            title="CALB → MICH",
            state="succeeded",
            params={"source_ids": ["a"]},
            summary="源域 1 个数据集",
        )
        second = unit.analysis_runs.create(
            kind="battery_index",
            title="重建分析索引",
            state="running",
            params={"force": True},
        )
        third = unit.analysis_runs.create(
            kind="domain_shift",
            title="Nagata → CALCE",
            state="failed",
            params={},
            error="boom",
        )

    with db.unit_of_work() as unit:
        page = unit.analysis_runs.list(q=None, kind=None, state=None, page=1, page_size=2)
        assert page["total"] == 3
        assert [item["id"] for item in page["items"]] == [third["id"], second["id"]]
        assert "result" not in page["items"][0]

        searched = unit.analysis_runs.list(
            q="CALB", kind="domain_shift", state="succeeded", page=1, page_size=10
        )
        assert [item["id"] for item in searched["items"]] == [first["id"]]
        assert searched["total"] == 1
        by_summary = unit.analysis_runs.list(
            q="1 个数据集", kind=None, state=None, page=1, page_size=10
        )
        assert [item["id"] for item in by_summary["items"]] == [first["id"]]

        assert (
            unit.analysis_runs.list(
                q=None, kind="battery_index", state="failed", page=1, page_size=10
            )["items"]
            == []
        )

        archived = unit.analysis_runs.archive(first["id"], utc_now())
        assert archived is not None and archived["archived_at"]

    with db.unit_of_work() as unit:
        assert unit.analysis_runs.get(first["id"]) is None
        assert unit.analysis_runs.get(first["id"], include_archived=True) is not None
        page = unit.analysis_runs.list(q=None, kind=None, state=None, page=1, page_size=10)
        assert page["total"] == 2
        assert first["id"] not in {item["id"] for item in page["items"]}
    db.engine.dispose()


def seed_sources(unit: Any) -> tuple[str, str]:
    source = unit.resources.add_source("Source", "demo", "available")
    ready = unit.resources.add_battery(
        {
            "source_id": source["id"],
            "file_name": "ready.pkl",
            "relative_key": "ready.pkl",
            "availability": "available",
            "metadata": {},
        }
    )
    broken = unit.resources.add_battery(
        {
            "source_id": source["id"],
            "file_name": "broken.pkl",
            "relative_key": "broken.pkl",
            "availability": "available",
            "metadata": {},
        }
    )
    with unit.session.no_autoflush:
        digest = "a" * 64
        unit.session.add(
            BatteryAnalysisRow(
                content_sha256=digest,
                status="ready",
                schema_version=contract.SCHEMA_VERSION,
                metadata_json={},
                cycles={},
                trajectory={},
                details={},
                cycle_count=1,
                valid_discharge_points=1,
            )
        )
        unit.session.add(
            BatteryAnalysisStatusRow(
                battery_id=ready["id"],
                content_sha256=digest,
                state="ready",
            )
        )
        unit.session.add(
            BatteryAnalysisStatusRow(
                battery_id=broken["id"],
                content_sha256=None,
                state="failed",
                error="bad file",
            )
        )
        unit.session.flush()
    return source["id"], digest


def test_index_run_derives_progress_and_persists_terminal_summary(tmp_path: Path) -> None:
    db = database(tmp_path)
    with db.unit_of_work() as unit:
        source_id, _ = seed_sources(unit)
        job = SchedulerJobRow(
            kind="analysis_index",
            state="running",
            progress={
                "analyzed": 1,
                "failed": 1,
                "pending": 0,
                "total": 2,
                "job_total": 2,
                "job_done": 1,
            },
            started_at="2026-01-01T00:00:00+00:00",
        )
        unit.session.add(job)
        unit.session.flush()
        job_id = job.id

    service = AnalysisRunService(db.unit_of_work, SimpleNamespace(), SimpleNamespace())
    run = service.record_battery_index(job_id, force=False, source_ids=[source_id])
    assert run["state"] == "queued"
    assert run["progress_total"] == 0

    live = service.detail(run["id"])
    assert live["state"] == "running"
    assert (live["progress_done"], live["progress_total"]) == (1, 2)
    assert live["summary"] == "已分析 1 / 2 块电池"
    assert live["started_at"] == "2026-01-01T00:00:00+00:00"
    assert live["result"] is None

    with db.unit_of_work() as unit:
        job = unit.session.get(SchedulerJobRow, job_id)
        assert job is not None
        job.state = "succeeded"
        job.progress = {
            "analyzed": 2,
            "failed": 0,
            "pending": 0,
            "total": 2,
            "job_total": 2,
            "job_done": 2,
        }
        job.finished_at = "2026-01-01T00:10:00+00:00"
        job.cleared_at = utc_now()

    done = service.detail(run["id"])
    assert done["state"] == "succeeded"
    assert (done["progress_done"], done["progress_total"]) == (2, 2)
    assert done["finished_at"] == "2026-01-01T00:10:00+00:00"
    assert done["summary"] == "分析索引完成：已分析 1 / 2 块电池"
    assert done["result"]["coverage"] == {
        "analyzed": 1,
        "failed": 1,
        "pending": 0,
        "total": 2,
    }
    assert done["result"]["sources"][0]["name"] == "Source"

    with db.unit_of_work() as unit:
        persisted = unit.session.get(AnalysisRunRow, run["id"])
        assert persisted is not None
        assert persisted.state == "succeeded"
        assert persisted.result is not None
    db.engine.dispose()


def test_starting_the_same_index_job_twice_keeps_one_run(tmp_path: Path) -> None:
    db = database(tmp_path)
    service = AnalysisRunService(db.unit_of_work, SimpleNamespace(), SimpleNamespace())
    first = service.record_battery_index("job-1", force=False, source_ids=None)
    second = service.record_battery_index("job-1", force=False, source_ids=None)
    assert second["id"] == first["id"]
    db.engine.dispose()


def test_rerun_selects_stored_parameters_and_keeps_the_original(tmp_path: Path) -> None:
    db = database(tmp_path)

    class Scheduler:
        def __init__(self) -> None:
            self.calls: list[dict[str, Any]] = []

        def submit(self, kind: str, payload: dict[str, Any], **options: Any) -> Any:
            self.calls.append({"kind": kind, "payload": payload, "options": options})
            return SimpleNamespace(id="job-rerun")

    class Domain:
        def __init__(self) -> None:
            self.calls: list[dict[str, Any]] = []

        def analyze(self, request: dict[str, Any]) -> dict[str, Any]:
            self.calls.append(request)
            return {
                "summary": {
                    "source_count": 1,
                    "target_count": 1,
                    "feature_count": 4,
                    "sample_count": 10,
                    "sample_unit": "循环",
                },
                "shift": [],
            }

    scheduler = Scheduler()
    domain = Domain()
    service = AnalysisRunService(db.unit_of_work, scheduler, domain)
    with db.unit_of_work() as unit:
        source = unit.resources.add_source("Source", "demo", "available")
        target = unit.resources.add_source("Target", "demo", "available")
        index = unit.analysis_runs.create(
            kind="battery_index",
            title="重建分析索引",
            state="succeeded",
            params={"source_ids": [source["id"]], "force": True},
        )
        analysis = unit.analysis_runs.create(
            kind="domain_shift",
            title="Source → Target",
            state="succeeded",
            params={"source_ids": [source["id"]], "target_ids": [target["id"]]},
            result={"shift": []},
        )

    index_rerun = service.rerun(index["id"])
    assert index_rerun["id"] != index["id"]
    assert index_rerun["params"] == {"source_ids": [source["id"]], "force": True}
    assert scheduler.calls == [
        {
            "kind": "analysis_index",
            "payload": {"source_ids": [source["id"]], "force": True},
            "options": {"requested_device": "cpu", "min_free_bytes": 0},
        }
    ]
    assert service.find(index["id"])["title"] == "重建分析索引"

    analysis_rerun = service.rerun(analysis["id"])
    assert analysis_rerun["id"] != analysis["id"]
    assert analysis_rerun["state"] == "succeeded"
    assert analysis_rerun["result"] == {
        "summary": {
            "source_count": 1,
            "target_count": 1,
            "feature_count": 4,
            "sample_count": 10,
            "sample_unit": "循环",
        },
        "shift": [],
    }
    assert domain.calls == [{"source_ids": [source["id"]], "target_ids": [target["id"]]}]
    assert service.find(analysis["id"])["state"] == "succeeded"

    with db.unit_of_work() as unit:
        logs = unit.operation_logs.list(q=None, category="analysis", page=1, page_size=20)
    assert [item["action"] for item in logs["items"]] == [
        "重新运行分析",
        "重新运行分析",
    ]
    db.engine.dispose()


def test_a_failing_domain_analysis_is_recorded_and_raised(tmp_path: Path) -> None:
    db = database(tmp_path)

    class Failing:
        def analyze(self, request: dict[str, Any]) -> dict[str, Any]:
            raise DomainError("invalid_input", "可用特征少于 2 个")

    service = AnalysisRunService(db.unit_of_work, SimpleNamespace(), Failing())
    with db.unit_of_work() as unit:
        source = unit.resources.add_source("Source", "demo", "available")
        target = unit.resources.add_source("Target", "demo", "available")
    request = {"source_ids": [source["id"]], "target_ids": [target["id"]]}
    with pytest.raises(DomainError) as failure:
        service.run_domain_shift(request)
    assert failure.value.symbol == "invalid_input"

    page = service.list_runs(q=None, kind="domain_shift", state="failed", page=1, page_size=10)
    assert page["total"] == 1
    assert page["items"][0]["title"] == "Source → Target"
    assert "特征少于 2" in page["items"][0]["error"]
    assert page["items"][0]["summary"] == "域差异分析失败"

    rerun = service.rerun(page["items"][0]["id"])
    assert rerun["state"] == "failed"
    assert rerun["id"] != page["items"][0]["id"]
    db.engine.dispose()


def test_list_defers_the_stored_result_column(tmp_path: Path) -> None:
    db = database(tmp_path)
    with db.unit_of_work() as unit:
        unit.analysis_runs.create(
            kind="domain_shift",
            title="large result",
            state="succeeded",
            params={},
            result={"blob": "x" * 100_000},
        )

    statements: list[str] = []

    def capture(connection: Any, cursor: Any, statement: str, *args: Any) -> None:
        statements.append(statement)

    event.listen(db.engine, "before_cursor_execute", capture)
    try:
        with db.unit_of_work() as unit:
            page = unit.analysis_runs.list(q=None, kind=None, state=None, page=1, page_size=10)
    finally:
        event.remove(db.engine, "before_cursor_execute", capture)

    page_selects = [
        statement
        for statement in statements
        if statement.lstrip().startswith("SELECT analysis_runs.")
    ]
    assert len(page_selects) == 1
    assert "analysis_runs.result" not in page_selects[0]
    assert "analysis_runs.title" in page_selects[0]
    assert "result" not in page["items"][0]
    db.engine.dispose()


def test_list_mirrors_a_page_of_index_runs_with_one_job_query(tmp_path: Path) -> None:
    db = database(tmp_path)
    with db.unit_of_work() as unit:
        jobs = []
        for done in (1, 2, 3):
            job = SchedulerJobRow(
                kind="analysis_index",
                state="succeeded",
                progress={"job_done": done, "job_total": 3},
                started_at="2026-01-01T00:00:00+00:00",
                finished_at="2026-01-01T00:10:00+00:00",
            )
            unit.session.add(job)
            unit.session.flush()
            jobs.append(job)
            unit.analysis_runs.create(
                kind="battery_index",
                title=f"索引 {done}",
                state="queued",
                params={},
                scheduler_job_id=job.id,
            )

    service = AnalysisRunService(db.unit_of_work, SimpleNamespace(), SimpleNamespace())
    statements: list[str] = []

    def capture(connection: Any, cursor: Any, statement: str, *args: Any) -> None:
        statements.append(statement)

    event.listen(db.engine, "before_cursor_execute", capture)
    try:
        page = service.list_runs(q=None, kind=None, state=None, page=1, page_size=10)
    finally:
        event.remove(db.engine, "before_cursor_execute", capture)

    job_selects = [
        statement
        for statement in statements
        if "FROM jobs" in statement and statement.lstrip().startswith("SELECT")
    ]
    assert len(job_selects) == 1
    progress = {item["scheduler_job_id"]: item["progress_done"] for item in page["items"]}
    assert progress == {job.id: done for job, done in zip(jobs, (1, 2, 3), strict=True)}
    assert all(item["state"] == "succeeded" for item in page["items"])
    db.engine.dispose()
