"""SQL-backed job store: node heartbeats and delegates for each job kind."""

from __future__ import annotations

import time
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, func, select, update

from batteryland.common.errors import DomainError
from batteryland.common.time import utc_now
from batteryland.db.contracts import Record, UnitOfWorkFactory
from batteryland.db.models import (
    ExecutionRow,
    ExperimentRow,
    ResourceSnapshotRow,
    SchedulerJobRow,
    WorkerNodeRow,
)
from batteryland.scheduler.contract import (
    Allocation,
    Claim,
    JobBackend,
    JobEvent,
    JobRecord,
    JobStore,
    NodeRecord,
    NodeResources,
    ResourceRequest,
)
from batteryland.scheduler.states import ANALYSIS_INDEX_KIND, TRAIN_KIND

RESOURCE_SNAPSHOT_RETENTION = timedelta(hours=24)
RESOURCE_SNAPSHOT_PRUNE_INTERVAL = 60 * 60.0


class LocalJobStore(JobStore):
    """One machine's job store.

    Node heartbeats live here; every job kind supplies a backend that owns its
    own tables and transaction rules.  A claim is always delegated to exactly one
    backend, so the backend can re-count its stored active jobs in the same
    transaction that grants the slot.
    """

    def __init__(self, units: UnitOfWorkFactory, backends: Sequence[JobBackend]) -> None:
        self.units = units
        self.backends = list(backends)
        self._by_kind = {backend.kind: backend for backend in self.backends}
        self._snapshots_pruned_at: float | None = None

    def _backend(self, kind: str) -> JobBackend:
        backend = self._by_kind.get(kind)
        if backend is None:
            raise DomainError("unsupported_capability", f"No executor is registered for {kind}")
        return backend

    def heartbeat(self, node_id: str, resources: NodeResources) -> NodeRecord:
        timestamp = utc_now()
        value = resources.to_record()
        prune_snapshots = (
            self._snapshots_pruned_at is None
            or time.monotonic() - self._snapshots_pruned_at >= RESOURCE_SNAPSHOT_PRUNE_INTERVAL
        )
        with self.units() as unit:
            node = unit.session.get(WorkerNodeRow, node_id)
            if node is None:
                node = WorkerNodeRow(id=node_id, last_seen_at=timestamp, resources=value)
                unit.session.add(node)
            else:
                node.last_seen_at = timestamp
                node.resources = value
            unit.session.flush()
            unit.session.add(ResourceSnapshotRow(node_id=node_id, resources=value))
            if prune_snapshots:
                cutoff = (datetime.now(UTC) - RESOURCE_SNAPSHOT_RETENTION).isoformat()
                unit.session.execute(
                    delete(ResourceSnapshotRow).where(ResourceSnapshotRow.created_at < cutoff)
                )
        if prune_snapshots:
            self._snapshots_pruned_at = time.monotonic()
        return NodeRecord(id=node_id, last_seen_at=timestamp, resources=resources)

    def nodes(self) -> list[NodeRecord]:
        with self.units() as unit:
            rows = unit.session.scalars(select(WorkerNodeRow).order_by(WorkerNodeRow.id))
            return [
                NodeRecord(
                    id=row.id,
                    last_seen_at=row.last_seen_at,
                    resources=NodeResources.from_record(row.resources),
                )
                for row in rows
            ]

    def occupancy(self) -> dict[str, int]:
        result: dict[str, int] = {}
        for backend in self.backends:
            for device, count in backend.occupancy().items():
                result[device] = result.get(device, 0) + count
        return result

    def queued(self) -> list[JobRecord]:
        jobs = [job for backend in self.backends for job in backend.queued()]
        return sorted(
            jobs,
            key=lambda job: (
                job.request.priority,
                job.request.queue_order,
                job.created_at,
                job.id,
            ),
        )

    def enqueue(self, request: ResourceRequest, payload: Record) -> JobRecord:
        return self._backend(request.kind).enqueue(request, payload)

    def claim(
        self,
        job: JobRecord,
        allocation: Allocation,
        max_jobs_per_gpu: int,
        min_free_bytes: int,
    ) -> Claim:
        return self._backend(job.kind).claim(job, allocation, max_jobs_per_gpu, min_free_bytes)

    def active(self, node_id: str) -> list[JobRecord]:
        jobs = [job for backend in self.backends for job in backend.active(node_id)]
        return sorted(jobs, key=lambda job: (job.request.queue_order, job.id))

    def apply_event(self, job: JobRecord, event: JobEvent) -> JobRecord:
        return self._backend(job.kind).apply_event(job, event)

    def job(self, job_id: str) -> JobRecord:
        for backend in self.backends:
            try:
                return backend.job(job_id)
            except DomainError as exc:
                if exc.symbol != "not_found":
                    raise
        raise DomainError("not_found", "Scheduler job not found")

    def jobs(self) -> list[JobRecord]:
        return [job for backend in self.backends for job in backend.jobs()]

    def clear(self, states: set[str]) -> dict[str, int]:
        """Archive terminal rows of both persisted job kinds in one transaction.

        The experiment and the analysis-index records stay untouched; only the
        queue rows receive ``cleared_at``.  Rows already archived are skipped so
        repeating the request is idempotent.
        """
        now = utc_now()
        with self.units() as unit:
            session = unit.session
            train_filter = (
                ExecutionRow.cleared_at.is_(None),
                ExecutionRow.experiment_id.in_(
                    select(ExperimentRow.id).where(ExperimentRow.state.in_(states))
                ),
            )
            analysis_filter = (
                SchedulerJobRow.kind == ANALYSIS_INDEX_KIND,
                SchedulerJobRow.state.in_(states),
                SchedulerJobRow.cleared_at.is_(None),
            )
            train = session.scalar(
                select(func.count()).select_from(ExecutionRow).where(*train_filter)
            )
            analysis = session.scalar(
                select(func.count()).select_from(SchedulerJobRow).where(*analysis_filter)
            )
            session.execute(update(ExecutionRow).where(*train_filter).values(cleared_at=now))
            session.execute(update(SchedulerJobRow).where(*analysis_filter).values(cleared_at=now))
        return {TRAIN_KIND: int(train or 0), ANALYSIS_INDEX_KIND: int(analysis or 0)}

    def sweep(self) -> list[JobRecord]:
        swept: list[JobRecord] = []
        for backend in self.backends:
            swept.extend(backend.sweep())
        return swept
