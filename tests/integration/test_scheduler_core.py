"""A new job kind is only a store backend + executor; the core stays unchanged."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from batteryland.scheduler.contract import (
    FAILED_EVENT,
    FINISHED_EVENT,
    PAUSED_EVENT,
    PROGRESS_EVENT,
    RESUMED_EVENT,
    STARTED_EVENT,
    Allocation,
    Claim,
    JobEvent,
    JobObservation,
    JobProgressRecord,
    JobRecord,
    NodeRecord,
    NodeResources,
    ResourceRequest,
)
from batteryland.scheduler.core import SchedulerCore
from batteryland.scheduler.states import ACTIVE_JOB_STATES

NODE = "test-node"


@dataclass
class _Stored:
    job: JobRecord
    order: int
    assigned: str | None = None
    payload: dict[str, Any] = field(default_factory=dict)


class MemoryStore:
    def __init__(self) -> None:
        self.rows: dict[str, _Stored] = {}
        self.heartbeats: list[tuple[str, NodeResources]] = []
        self._order = 0

    def heartbeat(self, node_id: str, resources: NodeResources) -> NodeRecord:
        self.heartbeats.append((node_id, resources))
        return NodeRecord(id=node_id, last_seen_at="now", resources=resources)

    def nodes(self) -> list[NodeRecord]:
        return []

    def occupancy(self) -> dict[str, int]:
        result: dict[str, int] = {}
        for row in self.rows.values():
            if row.job.state in ACTIVE_JOB_STATES and row.assigned:
                result[row.assigned] = result.get(row.assigned, 0) + 1
        return result

    def queued(self) -> list[JobRecord]:
        return sorted(
            (row.job for row in self.rows.values() if row.job.state == "queued"),
            key=lambda job: (job.request.queue_order, job.id),
        )

    def enqueue(self, request: ResourceRequest, payload: dict[str, Any]) -> JobRecord:
        self._order += 1
        identity = f"job-{self._order}"
        job = JobRecord(
            id=identity,
            kind=request.kind,
            state="queued",
            request=ResourceRequest(
                kind=request.kind,
                requested_device=request.requested_device,
                slots=request.slots,
                min_free_bytes=request.min_free_bytes,
                priority=request.priority,
                queue_order=self._order,
            ),
            name=identity,
            created_at=f"2026-01-01T00:00:0{self._order}Z",
        )
        self.rows[identity] = _Stored(job=job, order=self._order, payload=payload)
        return job

    def claim(
        self,
        job: JobRecord,
        allocation: Allocation,
        max_jobs_per_gpu: int,
        min_free_bytes: int,
    ) -> Claim:
        row = self.rows[job.id]
        assert row.job.state == "queued"
        active = sum(
            1
            for other in self.rows.values()
            if other.job.state in ACTIVE_JOB_STATES and other.assigned == allocation.device
        )
        limit = max_jobs_per_gpu if allocation.device.startswith("cuda:") else 1
        assert active < limit
        row.assigned = allocation.device
        row.job = _replace(row.job, state="starting", assigned_device=allocation.device)
        return Claim(
            job=row.job,
            allocation=allocation,
            token=allocation.lease_id,
            revision=0,
            payload=dict(row.payload),
        )

    def active(self, node_id: str) -> list[JobRecord]:
        return [row.job for row in self.rows.values() if row.job.state in ACTIVE_JOB_STATES]

    def apply_event(self, job: JobRecord, event: JobEvent) -> JobRecord:
        row = self.rows[job.id]
        state = row.job.state
        progress = JobProgressRecord.from_record(event.data.get("progress"))
        if event.kind == STARTED_EVENT:
            state = "running"
        elif event.kind == PROGRESS_EVENT:
            state = "running"
        elif event.kind == PAUSED_EVENT:
            state = "paused"
        elif event.kind == RESUMED_EVENT:
            state = "queued"
        elif event.kind == FINISHED_EVENT:
            state = str(event.data.get("result") or "succeeded")
        elif event.kind == FAILED_EVENT:
            state = "failed"
        row.job = _replace(row.job, state=state, progress=progress or row.job.progress)
        return row.job

    def job(self, job_id: str) -> JobRecord:
        return self.rows[job_id].job

    def jobs(self) -> list[JobRecord]:
        return [row.job for row in self.rows.values()]

    def sweep(self) -> list[JobRecord]:
        return []


def _replace(job: JobRecord, **changes: Any) -> JobRecord:
    values = {field: getattr(job, field) for field in job.__dataclass_fields__}
    values.update(changes)
    return JobRecord(**values)


class CoarseExecutor:
    """Finishes after two observation passes; no scheduler-core changes needed."""

    kind = "demo"

    def __init__(self) -> None:
        self.launches: list[str] = []
        self.observations: list[str] = []
        self.collected: list[bool] = []
        self.stops: list[str] = []

    def launch(self, claim: Claim) -> list[JobEvent]:
        self.launches.append(claim.job.id)
        return [JobEvent(STARTED_EVENT, {})]

    def observe(self, job: JobRecord, resources: NodeResources) -> JobObservation:
        self.observations.append(job.id)
        if len(self.observations) < 2:
            return JobObservation(
                events=(
                    JobEvent(
                        PROGRESS_EVENT,
                        {"progress": JobProgressRecord(job_done=1, job_total=2).to_record()},
                    ),
                )
            )
        return JobObservation(
            events=(
                JobEvent(
                    FINISHED_EVENT,
                    {
                        "result": "succeeded",
                        "progress": JobProgressRecord(job_done=2, job_total=2).to_record(),
                    },
                ),
            )
        )

    def stop(self, job: JobRecord, stage: str) -> None:
        self.stops.append(stage)

    def collect(self, job: JobRecord, *, terminal: bool) -> None:
        self.collected.append(terminal)

    def progress(self, job: JobRecord) -> JobProgressRecord | None:
        return JobProgressRecord(job_done=1, job_total=2)

    def pause(self, job: JobRecord) -> list[JobEvent]:
        return [JobEvent(PAUSED_EVENT, {})]

    def resume(self, job: JobRecord) -> list[JobEvent]:
        return [JobEvent(RESUMED_EVENT, {})]

    def cancel(self, job: JobRecord) -> list[JobEvent]:
        return []


class EmptyProbe:
    def sample(self) -> NodeResources:
        return NodeResources(cpu_percent=1, memory_total=8, memory_available=4, gpus=())


def test_new_job_kind_runs_through_the_core_without_a_core_branch(tmp_path):
    store = MemoryStore()
    executor = CoarseExecutor()
    scheduler = SchedulerCore(
        scheduler_root=tmp_path / "scheduler",
        probe=EmptyProbe(),
        store=store,
        executors=[executor],
        node_id=NODE,
    )

    job = scheduler.submit("demo", {"payload": "anything"})

    assert job.state == "queued"
    assert store.queued() == [job]

    scheduler.tick()
    assert executor.launches == [job.id]
    assert store.job(job.id).state == "running"
    assert scheduler.last_action == f"started:{job.id}"

    scheduler.tick()
    assert store.job(job.id).state == "running"
    assert store.job(job.id).progress == JobProgressRecord(job_done=1, job_total=2)

    scheduler.tick()
    assert store.job(job.id).state == "succeeded"
    assert store.job(job.id).progress == JobProgressRecord(job_done=2, job_total=2)
    assert executor.observations == [job.id, job.id]


def test_a_cpu_job_does_not_need_a_gpu(tmp_path):
    store = MemoryStore()
    executor = CoarseExecutor()
    scheduler = SchedulerCore(
        scheduler_root=tmp_path / "scheduler",
        probe=EmptyProbe(),
        store=store,
        executors=[executor],
        node_id=NODE,
    )

    job = scheduler.submit("demo", {}, requested_device="cpu")
    scheduler.tick()

    assert store.job(job.id).assigned_device == "cpu"
    assert store.job(job.id).state == "running"
