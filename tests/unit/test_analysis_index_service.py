"""The analysis-index facade owns submission, recording and the operation log."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from batteryland.analysis.runs.index_jobs import AnalysisIndexService
from batteryland.analysis.runs.service import AnalysisRunService
from batteryland.audit.service import OperationLogService
from batteryland.common.errors import DomainError
from batteryland.db.database import Database
from batteryland.scheduler.contract import JobRecord, ResourceRequest
from tests.app_support import open_database


class FakeScheduler:
    """A scheduler core stand-in with the five methods the facade uses."""

    def __init__(self) -> None:
        self.row: JobRecord | None = None
        self.submissions: list[dict[str, Any]] = []

    def submit(
        self,
        kind: str,
        payload: dict[str, Any],
        *,
        requested_device: str = "cpu",
        slots: int = 1,
        min_free_bytes: int = 0,
        priority: int = 0,
        queue_order: int = 0,
    ) -> JobRecord:
        self.submissions.append(
            {
                "kind": kind,
                "payload": payload,
                "requested_device": requested_device,
                "min_free_bytes": min_free_bytes,
            }
        )
        if self.row is None or self.row.state in {"succeeded", "failed", "cancelled"}:
            self.row = JobRecord(
                id="job-1",
                kind=kind,
                state="queued",
                request=ResourceRequest(
                    kind=kind,
                    requested_device=requested_device,
                    min_free_bytes=min_free_bytes,
                ),
                created_at="2026-01-01T00:00:00+00:00",
                payload=payload,
            )
        return self.row

    def _require(self) -> JobRecord:
        assert self.row is not None
        return self.row

    def job(self, job_id: str) -> JobRecord:
        row = self._require()
        assert row.id == job_id
        return row

    def pause_job(self, job_id: str) -> JobRecord:
        row = self.job(job_id)
        self.row = JobRecord(
            id=row.id,
            kind=row.kind,
            state="paused",
            request=row.request,
            name=row.name,
            created_at=row.created_at,
            started_at=row.started_at,
            payload=row.payload,
        )
        return self._require()

    def resume_job(self, job_id: str) -> JobRecord:
        row = self.job(job_id)
        self.row = JobRecord(
            id=row.id,
            kind=row.kind,
            state="queued",
            request=row.request,
            name=row.name,
            created_at=row.created_at,
            started_at=row.started_at,
            payload=row.payload,
        )
        return self._require()

    def cancel_job(self, job_id: str) -> JobRecord:
        row = self.job(job_id)
        self.row = JobRecord(
            id=row.id,
            kind=row.kind,
            state="cancelled",
            request=row.request,
            name=row.name,
            created_at=row.created_at,
            started_at=row.started_at,
            finished_at="2026-01-01T00:01:00+00:00",
            payload=row.payload,
        )
        return self._require()


def fixture(tmp_path: Path):
    db = open_database(tmp_path / "platform.sqlite")
    scheduler = FakeScheduler()
    runs = AnalysisRunService(db.unit_of_work, scheduler, SimpleNamespace())
    operations = OperationLogService(db.unit_of_work)
    return db, scheduler, runs, AnalysisIndexService(scheduler, runs, operations)


def entries(db: Database) -> list[dict[str, Any]]:
    with db.unit_of_work() as unit:
        return unit.operation_logs.list(q=None, category="scheduler", page=1, page_size=20)["items"]


def test_start_records_the_run_and_the_operation_log(tmp_path: Path) -> None:
    db, scheduler, runs, service = fixture(tmp_path)
    try:
        row = service.start(source_ids=["source-a"], force=False)

        assert row.id == "job-1"
        assert scheduler.submissions == [
            {
                "kind": "analysis_index",
                "payload": {"source_ids": ["source-a"], "force": False},
                "requested_device": "cpu",
                "min_free_bytes": 0,
            }
        ]
        with db.unit_of_work() as unit:
            run = unit.analysis_runs.find_for_job("job-1")
        assert run is not None
        assert run["title"] == "分析索引"
        assert run["params"] == {"source_ids": ["source-a"], "force": False}
        logged = entries(db)
        assert len(logged) == 1
        assert {
            key: value for key, value in logged[0].items() if key not in {"id", "created_at"}
        } == {
            "category": "scheduler",
            "action": "启动分析索引",
            "target_kind": "analysis_index",
            "target_id": "job-1",
            "target_name": "建立分析索引",
            "summary": "启动建立分析索引",
            "detail": {"force": False, "source_count": 1},
            "actor": None,
        }
    finally:
        db.engine.dispose()


def test_force_start_uses_the_rebuild_label_and_records_no_source_count(tmp_path: Path) -> None:
    db, _, _, service = fixture(tmp_path)
    try:
        service.start(source_ids=None, force=True)

        entry = entries(db)[0]
        assert entry["target_name"] == "重建分析索引"
        assert entry["summary"] == "启动重建分析索引"
        assert entry["detail"] == {"force": True, "source_count": None}
        with db.unit_of_work() as unit:
            run = unit.analysis_runs.find_for_job("job-1")
        assert run is not None and run["title"] == "重建分析索引"
    finally:
        db.engine.dispose()


def test_pause_and_resume_gate_without_writing_the_log(tmp_path: Path) -> None:
    db, _, _, service = fixture(tmp_path)
    try:
        service.start(source_ids=None, force=False)
        before = entries(db)

        paused = service.pause("job-1")
        assert paused.state == "paused"
        resumed = service.resume("job-1")
        assert resumed.state == "queued"
        assert service.pause("job-1").state == "paused"
        assert service.pause("job-1").state == "paused"
        assert entries(db) == before
    finally:
        db.engine.dispose()


def test_cancel_records_the_previous_state_once(tmp_path: Path) -> None:
    db, scheduler, _, service = fixture(tmp_path)
    try:
        service.start(source_ids=None, force=False)
        service.pause("job-1")
        cancelled = service.cancel("job-1")

        assert cancelled.state == "cancelled"
        assert cancelled.finished_at is not None
        cancel_entries = [entry for entry in entries(db) if entry["action"] == "取消分析索引"]
        assert len(cancel_entries) == 1
        assert {
            key: value
            for key, value in cancel_entries[0].items()
            if key not in {"id", "created_at"}
        } == {
            "category": "scheduler",
            "action": "取消分析索引",
            "target_kind": "analysis_index",
            "target_id": "job-1",
            "target_name": "建立分析索引",
            "summary": "取消建立分析索引",
            "detail": {"previous_state": "paused"},
            "actor": None,
        }
        # A second cancel keeps the terminal row and writes no new entry.
        service.cancel("job-1")
        assert len([entry for entry in entries(db) if entry["action"] == "取消分析索引"]) == 1

        # A rebuilt job cancels under the rebuild label.
        scheduler.row = None
        service.start(source_ids=None, force=True)
        service.cancel("job-1")
        rebuilt = [
            entry
            for entry in entries(db)
            if entry["action"] == "取消分析索引" and entry["target_name"] == "重建分析索引"
        ]
        assert len(rebuilt) == 1
        assert rebuilt[0]["summary"] == "取消重建分析索引"
    finally:
        db.engine.dispose()


def test_finished_jobs_cannot_pause_resume_or_log_again(tmp_path: Path) -> None:
    db, scheduler, _, service = fixture(tmp_path)
    try:
        service.start(source_ids=None, force=False)
        assert scheduler.row is not None
        scheduler.row = JobRecord(
            id="job-1",
            kind="analysis_index",
            state="succeeded",
            request=scheduler.row.request,
            payload=scheduler.row.payload,
        )
        before = entries(db)

        with pytest.raises(DomainError) as paused:
            service.pause("job-1")
        assert paused.value.symbol == "conflict"
        assert paused.value.message == "A finished job cannot be paused"
        with pytest.raises(DomainError) as resumed:
            service.resume("job-1")
        assert resumed.value.symbol == "conflict"
        assert resumed.value.message == "A finished job cannot be resumed"

        assert service.cancel("job-1").state == "succeeded"
        assert entries(db) == before
    finally:
        db.engine.dispose()
