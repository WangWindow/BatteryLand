"""Operation-log repository/service: append, paging, search, filter, ordering."""

from collections.abc import Iterator
from pathlib import Path

import pytest

from batteryland.audit.record import OperationLogEntry
from batteryland.audit.service import OperationLogService
from batteryland.db.database import Database
from batteryland.db.models import OperationLogRow
from tests.app_support import open_database


@pytest.fixture
def database(tmp_path: Path) -> Iterator[Database]:
    database = open_database(tmp_path / "platform.sqlite")
    yield database
    database.engine.dispose()


def seed(database: Database) -> None:
    values = [
        ("log-1", "2026-01-01T00:00:01.000Z", "experiment", "创建实验", "CALCE"),
        ("log-2", "2026-01-01T00:00:02.000Z", "dataset", "创建数据集", "demo"),
        ("log-3", "2026-01-01T00:00:03.000Z", "experiment", "提交训练", "CALCE"),
        ("log-4", "2026-01-01T00:00:04.000Z", "checkpoint", "上传权重", "baseline"),
        ("log-5", "2026-01-01T00:00:05.000Z", "experiment", "删除实验", "other"),
    ]
    with database.unit_of_work() as unit:
        for identity, created_at, category, action, target in values:
            unit.session.add(
                OperationLogRow(
                    id=identity,
                    created_at=created_at,
                    category=category,
                    action=action,
                    target_kind="thing",
                    target_id=identity,
                    target_name=target,
                    summary=f"{action}「{target}」",
                    detail={"note": identity},
                )
            )


def test_list_returns_newest_first_with_paging(database: Database) -> None:
    seed(database)
    service = OperationLogService(database.unit_of_work)

    first = service.list(q=None, category=None, page=1, page_size=2)
    assert first["total"] == 5
    assert first["page"] == 1
    assert first["page_size"] == 2
    assert [item["id"] for item in first["items"]] == ["log-5", "log-4"]

    second = service.list(q=None, category=None, page=2, page_size=2)
    assert [item["id"] for item in second["items"]] == ["log-3", "log-2"]

    third = service.list(q=None, category=None, page=3, page_size=2)
    assert [item["id"] for item in third["items"]] == ["log-1"]


def test_search_covers_summary_and_target_name(database: Database) -> None:
    seed(database)
    service = OperationLogService(database.unit_of_work)

    by_target = service.list(q="CALCE", category=None, page=1, page_size=50)
    assert {item["id"] for item in by_target["items"]} == {"log-1", "log-3"}

    by_summary = service.list(q="baseline", category=None, page=1, page_size=50)
    assert [item["id"] for item in by_summary["items"]] == ["log-4"]


def test_category_filter_and_meta_labels(database: Database) -> None:
    seed(database)
    service = OperationLogService(database.unit_of_work)

    filtered = service.list(q=None, category="experiment", page=1, page_size=50)
    assert filtered["total"] == 3
    assert {item["category"] for item in filtered["items"]} == {"experiment"}

    unknown = service.list(q=None, category="missing", page=1, page_size=50)
    assert unknown["items"] == []
    assert unknown["total"] == 0

    meta = service.meta()
    labels = {item["value"]: item["label"] for item in meta["categories"]}
    assert labels["experiment"] == "实验"
    assert labels["dataset"] == "数据集"
    assert labels["scheduler"] == "调度任务"


def test_record_writes_an_entry(database: Database) -> None:
    service = OperationLogService(database.unit_of_work)
    created = service.record(
        OperationLogEntry(
            category="scheduler",
            action="清理任务队列",
            target_kind="scheduler_jobs",
            target_name="任务队列",
            summary="清理已完成任务 2 个",
            detail={"train": 1, "analysis_index": 1},
        )
    )
    assert created["actor"] is None
    assert created["detail"] == {"train": 1, "analysis_index": 1}

    listed = service.list(q="任务队列", category="scheduler", page=1, page_size=50)
    assert listed["total"] == 1
    assert listed["items"][0]["id"] == created["id"]
