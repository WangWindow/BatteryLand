"""Recording of battery index and domain-shift analysis runs."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from sqlalchemy import select

from batteryland.analysis.runs.service import AnalysisRunService
from batteryland.common.errors import DomainError
from batteryland.db.database import Database
from batteryland.db.models import AnalysisRunRow
from tests.app_support import open_database


def database(tmp_path: Path) -> Database:
    return open_database(tmp_path / "platform.sqlite")


def test_starting_the_same_index_job_twice_keeps_one_run(tmp_path: Path) -> None:
    db = database(tmp_path)
    service = AnalysisRunService(db.unit_of_work, SimpleNamespace(), SimpleNamespace())
    first = service.record_battery_index("job-1", force=False, source_ids=None)
    second = service.record_battery_index("job-1", force=False, source_ids=None)
    assert second["id"] == first["id"]
    db.engine.dispose()


def test_a_successful_domain_analysis_is_recorded_with_its_operation_log(tmp_path: Path) -> None:
    db = database(tmp_path)

    class Domain:
        def analyze(self, request: dict[str, Any]) -> dict[str, Any]:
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

    service = AnalysisRunService(db.unit_of_work, SimpleNamespace(), Domain())
    with db.unit_of_work() as unit:
        source = unit.resources.add_source("Source", "demo", "available")
        target = unit.resources.add_source("Target", "demo", "available")
    request = {"source_ids": [source["id"]], "target_ids": [target["id"]]}
    result = service.run_domain_shift(request)
    assert result["shift"] == []
    assert result["analysis_run_id"]

    with db.unit_of_work() as unit:
        row = unit.session.get(AnalysisRunRow, result["analysis_run_id"])
        assert row is not None
        assert row.kind == "domain_shift"
        assert row.title == "Source → Target"
        assert row.state == "succeeded"
        assert row.result["shift"] == []
        assert "analysis_run_id" not in row.result
        assert row.summary == "源域 1 个数据集，目标域 1 个数据集，4 个特征，10 个循环"
        logs = unit.operation_logs.list(q=None, category="analysis", page=1, page_size=20)
    assert [item["action"] for item in logs["items"]] == ["运行域差异分析"]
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

    with db.unit_of_work() as unit:
        rows = list(unit.session.scalars(select(AnalysisRunRow)))
    assert len(rows) == 1
    assert rows[0].kind == "domain_shift"
    assert rows[0].title == "Source → Target"
    assert rows[0].state == "failed"
    assert "特征少于 2" in rows[0].error
    assert rows[0].summary == "域差异分析失败"
    db.engine.dispose()
