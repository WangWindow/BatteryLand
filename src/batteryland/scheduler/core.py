"""In-process scheduler core: one tick loop for every job kind.

The core does not know what training or an analysis index build is.  It samples
this machine, heartbeats the node, asks the store what is queued, runs the pure
planner, claims a slot transactionally and hands the claim to an executor.  Each
subsequent tick observes active jobs through the same executors and applies the
events they report through the store.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Sequence
from pathlib import Path
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from batteryland.common.errors import DomainError
from batteryland.common.time import utc_now
from batteryland.scheduler.contract import (
    CANCELLED_EVENT,
    FAILED_EVENT,
    FINISHED_EVENT,
    PAUSED_EVENT,
    PROGRESS_EVENT,
    RESUMED_EVENT,
    STARTED_EVENT,
    UNCERTAIN_EVENT,
    Allocation,
    JobEvent,
    JobExecutor,
    JobProgressRecord,
    JobRecord,
    JobStore,
    NodeResources,
    ResourceProbe,
    ResourceRequest,
)
from batteryland.scheduler.planning import PlanningConfig, plan
from batteryland.scheduler.processes import RuntimeLease
from batteryland.scheduler.resources import ResourceSampler
from batteryland.scheduler.states import (
    ACTIVE_QUEUE_STATES,
    CLEAR_CATEGORIES,
    JOB_STATES,
    NEEDS_RECONCILIATION_STATE,
    TERMINAL_JOB_STATES,
)
from batteryland.scheduler.store import LocalJobStore
from batteryland.scheduler.view import job_view as build_job_view
from batteryland.scheduler.view import uses_live_progress

if TYPE_CHECKING:
    from collections.abc import Callable

logger = logging.getLogger(__name__)

__all__ = [
    "LocalJobStore",
    "PlanningConfig",
    "ResourceSampler",
    "RuntimeLease",
    "SchedulerCore",
]


class SchedulerCore:
    def __init__(
        self,
        *,
        data_dir: Path,
        probe: ResourceProbe,
        store: JobStore,
        executors: Sequence[JobExecutor],
        planning: PlanningConfig | None = None,
        queue_view: Callable[[], dict[str, Any]] | None = None,
        node_id: str | None = None,
    ) -> None:
        self.store = store
        self.probe = probe
        self.planning = planning or PlanningConfig()
        self.executors = {executor.kind: executor for executor in executors}
        self.queue_view = queue_view
        self.node_id = node_id or self._node_id(data_dir)
        self.last_action = "initialized"
        self.last_reason: str | None = None
        self.stop_stages: dict[str, tuple[str, float]] = {}

    @staticmethod
    def _node_id(data_dir: Path) -> str:
        folder = data_dir / "scheduler"
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / "node-id"
        if not path.exists():
            path.write_text(str(uuid4()))
        return path.read_text().strip()

    def _executor(self, job: JobRecord) -> JobExecutor:
        executor = self.executors.get(job.kind)
        if executor is None:
            raise DomainError("unsupported_capability", f"No executor is registered for {job.kind}")
        return executor

    @staticmethod
    def _resources(value: NodeResources | dict[str, Any]) -> NodeResources:
        return value if isinstance(value, NodeResources) else NodeResources.from_record(value)

    def tick(self) -> None:
        resources = self._resources(self.probe.sample())
        self.store.heartbeat(self.node_id, resources)
        active = self.store.active(self.node_id)
        for job in active:
            if job.state == NEEDS_RECONCILIATION_STATE:
                continue
            self._observe(job, resources)
        queued = [job for job in self.store.queued() if job.state == "queued"]
        if not queued:
            if not active:
                self.last_action = "idle"
            return
        admitted = plan(
            [job.request for job in queued],
            resources,
            self.store.occupancy(),
            self.planning,
        )
        if not admitted:
            self.last_action = "waiting-for-gpu"
            self.last_reason = resources.reason or "No GPU has a free slot"
            return
        remaining = list(queued)
        for request, device in admitted:
            # Match in queue order: identical requests still map to the first
            # remaining job, exactly as the planner saw them.
            index = next(
                (
                    index
                    for index, candidate in enumerate(remaining)
                    if candidate.request == request
                ),
                None,
            )
            if index is None:
                continue
            job = remaining.pop(index)
            allocation = Allocation(
                job_id=job.id,
                node_id=self.node_id,
                device=device,
                lease_id=str(uuid4()),
                granted_at=utc_now(),
            )
            try:
                claim = self.store.claim(
                    job,
                    allocation,
                    self.planning.max_jobs_per_gpu,
                    self.planning.min_free_bytes,
                )
            except DomainError as exc:
                # The plan is advisory; a racing change simply skips this candidate.
                self.last_reason = exc.message
                continue
            try:
                events = self._executor(claim.job).launch(claim)
            except Exception:
                logger.exception("Failed to launch %s job %s", claim.job.kind, claim.job.id)
                events = [JobEvent(FAILED_EVENT, {"error": "Job could not start"})]
            self._apply(claim.job, events, launched=True)
        self.last_reason = None

    def _observe(self, job: JobRecord, resources: NodeResources) -> None:
        executor = self._executor(job)
        try:
            observation = executor.observe(job, resources)
        except Exception:
            logger.exception("Failed to observe %s job %s", job.kind, job.id)
            return
        job = self._apply(job, observation.events)
        if observation.error:
            self.last_reason = observation.error
        if observation.alive and job.state == "stopping":
            stage = self._next_stop_stage(job.id)
            if stage:
                try:
                    executor.stop(job, stage)
                except Exception:
                    logger.exception("Failed to stop %s job %s", job.kind, job.id)
                    return
                self.stop_stages[job.id] = (stage, time.monotonic())
                self.last_action = f"{stage}:{job.id}"

    def _next_stop_stage(self, job_id: str) -> str | None:
        previous, began = self.stop_stages.get(job_id, ("", 0.0))
        now = time.monotonic()
        if not previous:
            return "interrupt"
        if previous == "interrupt" and now - began >= 10:
            return "terminate"
        if previous == "terminate" and now - began >= 5:
            return "kill"
        return None

    def _apply(
        self, job: JobRecord, events: Sequence[JobEvent], *, launched: bool = False
    ) -> JobRecord:
        for event in events:
            job = self.store.apply_event(job, event)
            self._record_action(job, event, launched=launched)
            if job.state != "stopping":
                self.stop_stages.pop(job.id, None)
        return job

    def _record_action(self, job: JobRecord, event: JobEvent, *, launched: bool) -> None:
        if event.kind == STARTED_EVENT:
            if job.kind == "analysis_index":
                self.last_action = f"analysis-started:{job.id}"
            else:
                self.last_action = f"started:{job.id}" if launched else f"observed-start:{job.id}"
        elif event.kind == FINISHED_EVENT:
            result = str(event.data.get("result") or "succeeded")
            if job.kind == "analysis_index" and result == "succeeded":
                self.last_action = f"analysis-succeeded:{job.id}"
            elif launched and result == "stopped":
                self.last_action = f"stopped-before-launch:{job.id}"
            else:
                self.last_action = f"{result}:{job.id}"
        elif event.kind == UNCERTAIN_EVENT:
            self.last_action = f"uncertain:{job.id}"
        elif event.kind == FAILED_EVENT:
            if job.kind == "analysis_index":
                self.last_action = f"analysis-failed:{job.id}"
            else:
                self.last_action = f"failed:{job.id}"
        elif event.kind == CANCELLED_EVENT:
            self.last_action = f"cancelled:{job.id}"
        elif event.kind == PAUSED_EVENT:
            self.last_action = f"paused:{job.id}"
        elif event.kind == RESUMED_EVENT:
            self.last_action = f"resumed:{job.id}"
        elif event.kind == PROGRESS_EVENT:
            if job.kind == "analysis_index" and job.state == "starting":
                self.last_action = f"analysis-started:{job.id}"

    # Public operations used by the HTTP edge and composition root ---------------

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
        request = ResourceRequest(
            kind=kind,
            requested_device=requested_device,
            slots=slots,
            min_free_bytes=min_free_bytes,
            priority=priority,
            queue_order=queue_order,
        )
        return self.store.enqueue(request, payload)

    def queue(self) -> dict[str, Any]:
        if self.queue_view is not None:
            return self.queue_view()
        waiting = [self._queue_view(job) for job in self.store.queued()]
        active = [
            self._queue_view(job) for job in self.store.jobs() if job.state in ACTIVE_QUEUE_STATES
        ]
        return {
            "waiting": waiting,
            "active": active,
            "dispatch_paused": False,
            "reason": None,
        }

    @staticmethod
    def _queue_view(job: JobRecord) -> dict[str, Any]:
        return {
            "id": job.id,
            "name": job.name,
            "kind": job.kind,
            "state": job.state,
            "revision": job.revision,
            "created_at": job.created_at,
            "requested_device": job.requested_device,
            "effective_device": job.assigned_device,
            "actual_device": job.payload.get("actual_device"),
            "actual_gpu_uuid": job.payload.get("actual_gpu_uuid"),
            "execution": job.payload.get("execution"),
            "collection": job.payload.get("collection", {"status": "unavailable", "error": None}),
        }

    def jobs(self) -> list[JobRecord]:
        return self.store.jobs()

    def job_view(self, job: JobRecord) -> dict[str, Any]:
        """Render one job; the executor may supply fresher progress than the row."""
        progress = job.progress
        if uses_live_progress(job):
            live = self.progress(job)
            if live is not None:
                progress = live
        return build_job_view(job, progress)

    def clear_jobs(self, category: str) -> dict[str, int]:
        """Archive terminal jobs for ``finished`` or ``abnormal`` categories."""
        states = CLEAR_CATEGORIES.get(category)
        if states is None:
            raise DomainError("invalid_input", f"Unknown job cleanup category: {category}")
        return self.store.clear(set(states))

    def job(self, job_id: str) -> JobRecord:
        return self.store.job(job_id)

    def progress(self, job: JobRecord) -> JobProgressRecord | None:
        return self._executor(job).progress(job)

    def resources(self) -> list[dict[str, Any]]:
        occupancy = self.store.occupancy()
        result: list[dict[str, Any]] = []
        for node in self.store.nodes():
            record = node.to_record()
            resources = dict(record.get("resources") or {})
            gpus = []
            for gpu in resources.get("gpus") or []:
                item = dict(gpu)
                device = f"cuda:{item.get('cuda_index')}"
                item["slots_total"] = self.planning.max_jobs_per_gpu
                item["slots_used"] = occupancy.get(device, 0)
                gpus.append(item)
            resources["gpus"] = gpus
            record["resources"] = resources
            result.append(record)
        return result

    def sweep(self) -> list[JobRecord]:
        return self.store.sweep()

    def _control(self, job_id: str, action: str) -> JobRecord:
        job = self.store.job(job_id)
        executor = self._executor(job)
        method = getattr(executor, action)
        events = method(job)
        return self._apply(job, events)

    def pause_job(self, job_id: str) -> JobRecord:
        return self._control(job_id, "pause")

    def resume_job(self, job_id: str) -> JobRecord:
        return self._control(job_id, "resume")

    def cancel_job(self, job_id: str) -> JobRecord:
        return self._control(job_id, "cancel")

    def active(self) -> list[JobRecord]:
        return self.store.active(self.node_id)


# Keep the job-state vocabulary importable from the core for the HTTP edge.
STATE_NAMES = JOB_STATES
TERMINAL_STATES = TERMINAL_JOB_STATES
