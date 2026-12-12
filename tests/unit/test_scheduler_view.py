"""One job view serves training and analysis-index jobs without drifting."""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from batteryland.scheduler.contract import (
    JobEvent,
    JobProgressRecord,
    JobRecord,
    NodeResources,
    ResourceRequest,
)
from batteryland.scheduler.core import SchedulerCore
from batteryland.scheduler.view import job_action, job_view, uses_live_progress


def training_job(state: str = "running") -> JobRecord:
    return JobRecord(
        id="train-1",
        kind="train",
        state=state,
        request=ResourceRequest(kind="train", requested_device="auto"),
        name="实验一",
        created_at="2026-01-01T00:00:00+00:00",
        assigned_device="cuda:1",
        started_at="2026-01-01T00:01:00+00:00",
        payload={},
    )


def analysis_job(*, force: bool = False, state: str = "running") -> JobRecord:
    return JobRecord(
        id="index-1",
        kind="analysis_index",
        state=state,
        request=ResourceRequest(kind="analysis_index", requested_device="cpu", min_free_bytes=0),
        created_at="2026-01-01T00:00:00+00:00",
        assigned_device="cpu",
        started_at="2026-01-01T00:01:00+00:00",
        payload={"force": force, "source_ids": None},
    )


@pytest.mark.parametrize(
    ("job", "event", "launched", "expected"),
    [
        (training_job(), JobEvent("started"), False, "observed-start:train-1"),
        (
            training_job(),
            JobEvent("finished", {"result": "stopped"}),
            True,
            "stopped-before-launch:train-1",
        ),
        (training_job(), JobEvent("finished", {"result": "stopped"}), False, "stopped:train-1"),
        (training_job(), JobEvent("uncertain"), False, "uncertain:train-1"),
        (analysis_job(), JobEvent("started"), True, "analysis-started:index-1"),
        (analysis_job(state="starting"), JobEvent("progress"), False, "analysis-started:index-1"),
        (analysis_job(), JobEvent("progress"), False, None),
        (analysis_job(), JobEvent("finished"), False, "analysis-succeeded:index-1"),
        (analysis_job(), JobEvent("failed"), False, "analysis-failed:index-1"),
        (analysis_job(), JobEvent("paused"), False, "paused:index-1"),
    ],
)
def test_last_action_preserves_public_labels(job, event, launched, expected) -> None:
    assert job_action(job, event, launched=launched) == expected


def test_training_view_keeps_its_specific_fields() -> None:
    progress = JobProgressRecord(analyzed=1, total=2, job_total=3, job_done=1)

    assert job_view(training_job(), progress) == {
        "id": "train-1",
        "kind": "train",
        "name": "实验一",
        "state": "running",
        "force": False,
        "requested_device": "auto",
        "assigned_device": "cuda:1",
        "created_at": "2026-01-01T00:00:00+00:00",
        "started_at": "2026-01-01T00:01:00+00:00",
        "finished_at": None,
        "progress": {
            "analyzed": 1,
            "failed": 0,
            "pending": 0,
            "total": 2,
            "job_total": 3,
            "job_done": 1,
        },
        "error": None,
        "experiment_id": "train-1",
    }


def test_analysis_view_keeps_its_labels_devices_and_owner() -> None:
    plain = job_view(analysis_job(), None)
    assert plain["kind"] == "analysis_index"
    assert plain["name"] == "建立分析索引"
    assert plain["force"] is False
    assert plain["requested_device"] == "cpu"
    assert plain["assigned_device"] == "cpu"
    assert plain["experiment_id"] is None
    assert plain["progress"] is None

    rebuilt = job_view(analysis_job(force=True), None)
    assert rebuilt["name"] == "重建分析索引"
    assert rebuilt["force"] is True


def test_the_core_refreshes_progress_for_the_same_states_as_before(tmp_path: Path) -> None:
    stored = JobProgressRecord(analyzed=1, total=1)
    live = JobProgressRecord(analyzed=2, total=2)

    class Executor:
        def __init__(self, kind: str) -> None:
            self.kind = kind

        def progress(self, job: JobRecord) -> JobProgressRecord | None:
            return live

    class Store:
        def jobs(self) -> list[JobRecord]:
            return []

    class Probe:
        def sample(self) -> NodeResources:
            return NodeResources()

    scheduler = SchedulerCore(
        scheduler_root=tmp_path / "scheduler",
        probe=Probe(),  # type: ignore[arg-type]
        store=Store(),  # type: ignore[arg-type]
        executors=[Executor("train"), Executor("analysis_index")],  # type: ignore[list-item]
    )

    def view(record: JobRecord) -> dict[str, Any]:
        return scheduler.job_view(record)

    running_analysis = replace(analysis_job(state="running"), progress=stored)
    assert view(running_analysis)["progress"] == live.to_record()

    done_analysis = replace(analysis_job(state="succeeded"), progress=stored)
    assert view(done_analysis)["progress"] == stored.to_record()

    queued_train = replace(training_job(state="queued"), progress=stored)
    assert view(queued_train)["progress"] == stored.to_record()

    running_train = replace(training_job(state="running"), progress=stored)
    assert view(running_train)["progress"] == live.to_record()

    assert uses_live_progress(running_analysis)
    assert not uses_live_progress(done_analysis)
    assert not uses_live_progress(queued_train)
    assert uses_live_progress(running_train)
