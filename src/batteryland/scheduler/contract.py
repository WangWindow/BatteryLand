"""Transport-neutral contract between the scheduler core and its adapters.

The scheduler runs inside the backend process and manages this one machine.  It
does not know about HTTP, SQLAlchemy, FastAPI, experiments, datasets or analysis:
it sees resource requests, allocations, persisted job records and executors that
perform the actual work.

Admission rules
---------------

* Queued jobs are considered in queue order: lower ``priority`` first, then
  lower ``queue_order``, then creation time and identity.  A caller that has no
  explicit ordering gets a stable, insertion-based order from its store.
* GPU jobs ask for ``auto``, ``cuda:N`` or ``cpu``.  ``auto`` takes the visible
  GPU with the most free memory (ties go to the lowest logical CUDA index).
* A GPU is eligible when its sampled free memory is at least the larger of the
  planning floor and the request's ``min_free_bytes`` and its occupied slots
  stay below the per-GPU slot limit.  ``slots`` defaults to one.
* A job that does not fit is skipped; it never blocks later candidates in the
  same pass.  A per-pass ledger reserves the slots granted earlier in the pass.
* CPU jobs use a separate CPU slot pool (one by default).  The analysis index is
  a CPU job, which is why it can start even when no GPU has room.
* There is no preemption, prediction, fair share, backfill or migration.  A
  running job keeps its device until its executor reports a terminal state.
* Claiming is transactional in the store implementation: it re-counts occupancy
  from stored active jobs, not from the heartbeat snapshot, so a racing change
  either loses cleanly or skips the candidate.

The store is the single source of truth for queue order and active occupancy.
The probe snapshot is advisory; a stale or incomplete snapshot can only make a
pass more conservative.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Protocol

from batteryland.common.types import Record

DEFAULT_MIN_FREE_BYTES = 2 * 1024**3
DEFAULT_MAX_JOBS_PER_GPU = 1
DEFAULT_MAX_JOBS_PER_CPU = 1

LIVE_JOB_STATES = frozenset({"queued", "starting", "running", "pausing", "paused"})
ACTIVE_JOB_STATES = frozenset({"starting", "running", "pausing"})
TERMINAL_JOB_STATES = frozenset({"succeeded", "failed", "cancelled"})
JOB_STATES = LIVE_JOB_STATES | TERMINAL_JOB_STATES

STOPPING_STATE = "stopping"
STOPPED_STATE = "stopped"
NEEDS_RECONCILIATION_STATE = "needs_reconciliation"

# Clearing a queue row is only ever an allow-list of terminal states.  Anything
# live (queued/starting/running/stopping/paused) is deliberately absent.
CLEAR_FINISHED_STATES = frozenset({"succeeded"})
CLEAR_ABNORMAL_STATES = frozenset(
    {"failed", NEEDS_RECONCILIATION_STATE, STOPPED_STATE, "cancelled"}
)
CLEAR_CATEGORIES: dict[str, frozenset[str]] = {
    "finished": CLEAR_FINISHED_STATES,
    "abnormal": CLEAR_ABNORMAL_STATES,
}

DEVICE_PATTERN = re.compile(r"(?:auto|cpu|cuda:\d+)")

STARTED_EVENT = "started"
PROGRESS_EVENT = "progress"
PAUSED_EVENT = "paused"
RESUMED_EVENT = "resumed"
FINISHED_EVENT = "finished"
FAILED_EVENT = "failed"
CANCELLED_EVENT = "cancelled"
UNCERTAIN_EVENT = "uncertain"
DEVICE_OBSERVED_EVENT = "device_observed"

EVENT_KINDS = frozenset(
    {
        STARTED_EVENT,
        PROGRESS_EVENT,
        PAUSED_EVENT,
        RESUMED_EVENT,
        FINISHED_EVENT,
        FAILED_EVENT,
        CANCELLED_EVENT,
        UNCERTAIN_EVENT,
        DEVICE_OBSERVED_EVENT,
    }
)


def _require_text(name: str, value: object) -> str:
    if not isinstance(value, str) or not value:
        raise ValueError(f"{name} must be a non-empty string")
    return value


def _require_non_negative_int(name: str, value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f"{name} must be a non-negative integer")
    return value


def _require_positive_int(name: str, value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise ValueError(f"{name} must be a positive integer")
    return value


@dataclass(frozen=True)
class ResourceRequest:
    """What a job needs from one machine.

    ``kind`` is the executor's key.  ``requested_device`` uses the same spelling
    as training configurations: ``auto``, ``cuda:N`` or ``cpu``.  ``priority``
    is a smaller-is-earlier hint; the current scheduler only uses it to break
    ties between job kinds and leaves normal training/analysis at zero.
    """

    kind: str
    requested_device: str = "auto"
    slots: int = 1
    min_free_bytes: int = DEFAULT_MIN_FREE_BYTES
    priority: int = 0
    queue_order: int = 0

    def __post_init__(self) -> None:
        _require_text("kind", self.kind)
        if (
            not isinstance(self.requested_device, str)
            or DEVICE_PATTERN.fullmatch(self.requested_device) is None
        ):
            raise ValueError("requested_device must be auto, cpu or cuda:N")
        _require_positive_int("slots", self.slots)
        _require_non_negative_int("min_free_bytes", self.min_free_bytes)
        if isinstance(self.priority, bool) or not isinstance(self.priority, int):
            raise ValueError("priority must be an integer")
        _require_non_negative_int("queue_order", self.queue_order)

    @property
    def gpu(self) -> bool:
        return self.requested_device != "cpu"


@dataclass(frozen=True)
class GpuResources:
    """One visible CUDA device as reported by the resource probe."""

    cuda_index: int
    uuid: str | None
    total_bytes: int
    free_bytes: int
    used_bytes: int | None = None
    utilization_percent: float | None = None
    process_pids: tuple[int, ...] | None = None
    slots_total: int = DEFAULT_MAX_JOBS_PER_GPU
    slots_used: int = 0
    reason: str | None = None

    def to_record(self) -> Record:
        return {
            "cuda_index": self.cuda_index,
            "uuid": self.uuid,
            "total_bytes": self.total_bytes,
            "free_bytes": self.free_bytes,
            "memory_used_bytes": self.used_bytes,
            "utilization_percent": self.utilization_percent,
            "process_pids": list(self.process_pids) if self.process_pids is not None else None,
            "slots_total": self.slots_total,
            "slots_used": self.slots_used,
            "reason": self.reason,
        }

    @classmethod
    def from_record(cls, value: object) -> GpuResources:
        if not isinstance(value, dict):
            raise ValueError("GPU record must be a mapping")
        index = value.get("cuda_index")
        if isinstance(index, bool) or not isinstance(index, int) or index < 0:
            raise ValueError("cuda_index must be a non-negative integer")
        total = value.get("total_bytes")
        free = value.get("free_bytes")
        used = value.get("memory_used_bytes", value.get("used_bytes"))
        pids = value.get("process_pids")
        return cls(
            cuda_index=index,
            uuid=value.get("uuid") if isinstance(value.get("uuid"), str) else None,
            total_bytes=total if isinstance(total, int) else 0,
            free_bytes=free if isinstance(free, int) else 0,
            used_bytes=used if isinstance(used, int) else None,
            utilization_percent=(
                float(value["utilization_percent"])
                if isinstance(value.get("utilization_percent"), (int, float))
                else None
            ),
            process_pids=(
                tuple(int(pid) for pid in pids if isinstance(pid, int))
                if isinstance(pids, list)
                else None
            ),
            slots_total=(
                value["slots_total"]
                if isinstance(value.get("slots_total"), int)
                else DEFAULT_MAX_JOBS_PER_GPU
            ),
            slots_used=(value["slots_used"] if isinstance(value.get("slots_used"), int) else 0),
            reason=value.get("reason") if isinstance(value.get("reason"), str) else None,
        )


@dataclass(frozen=True)
class NodeResources:
    """Host plus per-GPU resources for the one machine the scheduler manages."""

    cpu_percent: float | None = None
    memory_total: int = 0
    memory_available: int = 0
    gpus: tuple[GpuResources, ...] = ()
    reason: str | None = None

    def to_record(self) -> Record:
        return {
            "cpu_percent": self.cpu_percent,
            "memory_total": self.memory_total,
            "memory_available": self.memory_available,
            "gpus": [gpu.to_record() for gpu in self.gpus],
            "reason": self.reason,
        }

    @classmethod
    def from_record(cls, value: object) -> NodeResources:
        if isinstance(value, NodeResources):
            return value
        if not isinstance(value, dict):
            raise ValueError("node resources must be a mapping")
        raw_gpus = value.get("gpus")
        gpus: list[GpuResources] = []
        if isinstance(raw_gpus, list):
            for raw in raw_gpus:
                try:
                    gpus.append(GpuResources.from_record(raw))
                except ValueError:
                    # A malformed GPU entry is ignored; the planner simply sees
                    # one fewer candidate and the reason remains visible.
                    continue
        return cls(
            cpu_percent=(
                float(value["cpu_percent"])
                if isinstance(value.get("cpu_percent"), (int, float))
                else None
            ),
            memory_total=(
                value["memory_total"] if isinstance(value.get("memory_total"), int) else 0
            ),
            memory_available=(
                value["memory_available"] if isinstance(value.get("memory_available"), int) else 0
            ),
            gpus=tuple(gpus),
            reason=value.get("reason") if isinstance(value.get("reason"), str) else None,
        )


@dataclass(frozen=True)
class NodeRecord:
    """A node heartbeat plus its last resource sample."""

    id: str
    last_seen_at: str
    resources: NodeResources

    def to_record(self) -> Record:
        return {
            "id": self.id,
            "last_seen_at": self.last_seen_at,
            "resources": self.resources.to_record(),
        }


@dataclass(frozen=True)
class JobProgress:
    """Progress shared by job views; fields not used by a kind stay zero."""

    analyzed: int = 0
    failed: int = 0
    pending: int = 0
    total: int = 0
    job_total: int = 0
    job_done: int = 0
    extra: Record = field(default_factory=dict)

    def to_record(self) -> Record:
        return {
            "analyzed": self.analyzed,
            "failed": self.failed,
            "pending": self.pending,
            "total": self.total,
            "job_total": self.job_total,
            "job_done": self.job_done,
            **self.extra,
        }

    @classmethod
    def from_record(cls, value: object) -> JobProgress | None:
        if value is None or not isinstance(value, dict):
            return None
        known = {"analyzed", "failed", "pending", "total", "job_total", "job_done"}
        return cls(
            analyzed=_int(value.get("analyzed")),
            failed=_int(value.get("failed")),
            pending=_int(value.get("pending")),
            total=_int(value.get("total")),
            job_total=_int(value.get("job_total")),
            job_done=_int(value.get("job_done")),
            extra={key: item for key, item in value.items() if key not in known},
        )


def _int(value: object) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


@dataclass(frozen=True)
class JobRecord:
    """The core's view of one persisted job, independent of its storage table."""

    id: str
    kind: str
    state: str
    request: ResourceRequest
    name: str = ""
    created_at: str = ""
    assigned_device: str | None = None
    started_at: str | None = None
    finished_at: str | None = None
    progress: JobProgress | None = None
    error: str | None = None
    revision: int = 0
    claim_token: str | None = None
    payload: Record = field(default_factory=dict)

    @property
    def requested_device(self) -> str:
        return self.request.requested_device


@dataclass(frozen=True)
class Allocation:
    """A granted placement.  ``lease_id`` identifies this admission attempt."""

    job_id: str
    node_id: str
    device: str
    lease_id: str
    granted_at: str

    def __post_init__(self) -> None:
        _require_text("job_id", self.job_id)
        _require_text("node_id", self.node_id)
        if not isinstance(self.device, str) or DEVICE_PATTERN.fullmatch(self.device) is None:
            raise ValueError("device must be auto, cpu or cuda:N")
        _require_text("lease_id", self.lease_id)
        _require_text("granted_at", self.granted_at)


@dataclass(frozen=True)
class Claim:
    """The result of a transactional claim by an executor-specific store."""

    job: JobRecord
    allocation: Allocation
    token: str
    revision: int
    payload: Record = field(default_factory=dict)


@dataclass(frozen=True)
class JobEvent:
    """A state change produced by an executor and applied by the job store."""

    kind: str
    data: Record = field(default_factory=dict)
    event_id: str = ""

    def __post_init__(self) -> None:
        if self.kind not in EVENT_KINDS:
            raise ValueError(f"unknown job event kind: {self.kind}")


@dataclass(frozen=True)
class JobObservation:
    """One observation pass over a live job.

    ``events`` are applied in order.  ``alive`` lets the core run the shared
    stop escalation for jobs that are already stopping.  ``error`` is diagnostic
    only and does not change the job state.
    """

    events: tuple[JobEvent, ...] = ()
    alive: bool | None = None
    error: str | None = None


class ResourceProbe(Protocol):
    """Samples this machine.  Implementations must never raise for missing GPUs."""

    def sample(self) -> NodeResources: ...


class JobExecutor(Protocol):
    """Performs one job kind.  No HTTP or transport concepts cross this line."""

    kind: str

    def launch(self, claim: Claim) -> list[JobEvent]: ...

    def observe(self, job: JobRecord, resources: NodeResources) -> JobObservation: ...

    def stop(self, job: JobRecord, stage: str) -> None: ...

    def collect(self, job: JobRecord, *, terminal: bool) -> None: ...

    def progress(self, job: JobRecord) -> JobProgress | None: ...

    def pause(self, job: JobRecord) -> list[JobEvent]: ...

    def resume(self, job: JobRecord) -> list[JobEvent]: ...

    def cancel(self, job: JobRecord) -> list[JobEvent]: ...


class JobBackend(Protocol):
    """Storage adapter for one job kind.

    ``claim`` must run in one transaction and count occupancy from stored active
    jobs.  It may raise ``DomainError`` to refuse an advisory plan.
    """

    kind: str

    def enqueue(self, request: ResourceRequest, payload: Record) -> JobRecord: ...

    def queued(self) -> list[JobRecord]: ...

    def occupancy(self) -> dict[str, int]: ...

    def claim(
        self,
        job: JobRecord,
        allocation: Allocation,
        max_jobs_per_gpu: int,
        min_free_bytes: int,
    ) -> Claim: ...

    def active(self, node_id: str) -> list[JobRecord]: ...

    def apply_event(self, job: JobRecord, event: JobEvent) -> JobRecord: ...

    def job(self, job_id: str) -> JobRecord: ...

    def jobs(self) -> list[JobRecord]: ...

    def sweep(self) -> list[JobRecord]: ...


class JobStore(Protocol):
    """The core-facing store: node heartbeats plus every registered backend."""

    def clear(self, states: set[str]) -> dict[str, int]: ...

    def heartbeat(self, node_id: str, resources: NodeResources) -> NodeRecord: ...

    def nodes(self) -> list[NodeRecord]: ...

    def occupancy(self) -> dict[str, int]: ...

    def queued(self) -> list[JobRecord]: ...

    def enqueue(self, request: ResourceRequest, payload: Record) -> JobRecord: ...

    def claim(
        self,
        job: JobRecord,
        allocation: Allocation,
        max_jobs_per_gpu: int,
        min_free_bytes: int,
    ) -> Claim: ...

    def active(self, node_id: str) -> list[JobRecord]: ...

    def apply_event(self, job: JobRecord, event: JobEvent) -> JobRecord: ...

    def job(self, job_id: str) -> JobRecord: ...

    def jobs(self) -> list[JobRecord]: ...

    def sweep(self) -> list[JobRecord]: ...
