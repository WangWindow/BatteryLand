"""Scheduler adapters for the persisted battery analysis index job.

The analysis service owns the worker pool and its progress counters; this module
only translates its status into the scheduler's generic job records/events and
persists the job row in the existing ``jobs`` table.
"""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from batteryland.common.errors import DomainError
from batteryland.common.time import utc_now
from batteryland.db.contracts import Record, UnitOfWorkFactory
from batteryland.db.models import AnalysisRunRow, QueueSequenceRow, SchedulerJobRow
from batteryland.scheduler.contract import (
    CANCELLED_EVENT,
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
    NodeResources,
    ResourceRequest,
)
from batteryland.scheduler.states import (
    ACTIVE_JOB_STATES,
    ANALYSIS_INDEX_JOB_NAME,
    ANALYSIS_INDEX_REBUILD_JOB_NAME,
    LIVE_JOB_STATES,
)
from batteryland.scheduler.states import ANALYSIS_INDEX_KIND as ANALYSIS_KIND

logger = logging.getLogger(__name__)

CPU_QUEUE_ORDER = 10**12


def progress_from_status(status: Record) -> JobProgressRecord:
    job = status.get("job") or {}
    return JobProgressRecord(
        analyzed=int(status.get("analyzed") or 0),
        failed=int(status.get("failed") or 0),
        pending=int(status.get("pending") or 0),
        total=int(status.get("total") or 0),
        job_total=int(job.get("total") or 0),
        job_done=int(job.get("done") or 0),
    )


def _job_value(row: SchedulerJobRow) -> JobRecord:
    return JobRecord(
        id=row.id,
        kind=ANALYSIS_KIND,
        state=row.state,
        request=ResourceRequest(
            kind=ANALYSIS_KIND,
            requested_device="cpu",
            slots=1,
            min_free_bytes=0,
            priority=0,
            queue_order=CPU_QUEUE_ORDER,
        ),
        assigned_device="cpu",
        created_at=row.created_at,
        started_at=row.started_at,
        finished_at=row.finished_at,
        progress=JobProgressRecord.from_record(row.progress),
        error=row.error,
        payload={
            "force": bool(row.force),
            "source_ids": row.requested_source_ids,
            "name": (ANALYSIS_INDEX_REBUILD_JOB_NAME if row.force else ANALYSIS_INDEX_JOB_NAME),
        },
    )


def _serialize_job_writer(session: Any) -> None:
    # Make the write first so SQLite serializes concurrent callers before
    # they read whether a live job already exists.
    session.execute(
        sqlite_insert(QueueSequenceRow)
        .values(id=1, value=0)
        .on_conflict_do_nothing(index_elements=[QueueSequenceRow.id])
    )
    session.execute(
        update(QueueSequenceRow)
        .where(QueueSequenceRow.id == 1)
        .values(value=QueueSequenceRow.value)
    )


class AnalysisIndexStore:
    kind = ANALYSIS_KIND

    def __init__(self, units: UnitOfWorkFactory) -> None:
        self.units = units

    def enqueue(self, request: ResourceRequest, payload: Record) -> JobRecord:
        if request.kind != ANALYSIS_KIND or request.requested_device != "cpu":
            raise DomainError("unsupported_capability", "Analysis index is a CPU job")
        source_ids = payload.get("source_ids")
        if source_ids is not None:
            source_ids = [str(item) for item in source_ids]
        with self.units() as unit:
            session = unit.session
            _serialize_job_writer(session)
            live = self._live_analysis_index(session)
            if live is not None:
                return _job_value(live)
            row = SchedulerJobRow(
                kind=ANALYSIS_KIND,
                state="queued",
                force=bool(payload.get("force")),
                requested_source_ids=source_ids,
            )
            session.add(row)
            session.flush()
            return _job_value(row)

    @staticmethod
    def _live_analysis_index(session: Any) -> SchedulerJobRow | None:
        return session.scalar(
            select(SchedulerJobRow)
            .where(
                SchedulerJobRow.kind == ANALYSIS_KIND,
                SchedulerJobRow.state.in_(LIVE_JOB_STATES),
            )
            .order_by(SchedulerJobRow.created_at)
            .limit(1)
        )

    def queued(self) -> list[JobRecord]:
        with self.units() as unit:
            rows = unit.session.scalars(
                select(SchedulerJobRow)
                .where(
                    SchedulerJobRow.kind == ANALYSIS_KIND,
                    SchedulerJobRow.state == "queued",
                )
                .order_by(SchedulerJobRow.created_at, SchedulerJobRow.id)
            )
            return [_job_value(row) for row in rows]

    def occupancy(self) -> dict[str, int]:
        with self.units() as unit:
            count = unit.session.scalar(
                select(func.count())
                .select_from(SchedulerJobRow)
                .where(
                    SchedulerJobRow.kind == ANALYSIS_KIND,
                    SchedulerJobRow.state.in_(ACTIVE_JOB_STATES),
                )
            )
        return {"cpu": int(count or 0)}

    def claim(
        self,
        job: JobRecord,
        allocation: Allocation,
        max_jobs_per_gpu: int,
        min_free_bytes: int,
    ) -> Claim:
        with self.units() as unit:
            row = unit.session.get(SchedulerJobRow, job.id)
            if row is None or row.kind != ANALYSIS_KIND:
                raise DomainError("not_found", "Scheduler job not found")
            if row.state != "queued":
                raise DomainError("conflict", "Analysis index is not queued")
            resumed = row.started_at is not None
            if row.started_at is None:
                row.started_at = utc_now()
            row.state = "starting"
            row.error = None
            unit.session.flush()
            value = _job_value(row)
            return Claim(
                job=value,
                allocation=allocation,
                token=allocation.lease_id,
                revision=0,
                payload={
                    "force": bool(row.force) and not resumed,
                    "source_ids": row.requested_source_ids,
                    "resumed": resumed,
                },
            )

    def active(self, node_id: str) -> list[JobRecord]:
        with self.units() as unit:
            rows = unit.session.scalars(
                select(SchedulerJobRow)
                .where(
                    SchedulerJobRow.kind == ANALYSIS_KIND,
                    SchedulerJobRow.state.in_(ACTIVE_JOB_STATES),
                )
                .order_by(SchedulerJobRow.created_at, SchedulerJobRow.id)
            )
            return [_job_value(row) for row in rows]

    def apply_event(self, job: JobRecord, event: JobEvent) -> JobRecord:
        with self.units() as unit:
            row = unit.session.get(SchedulerJobRow, job.id)
            if row is None or row.kind != ANALYSIS_KIND:
                raise DomainError("not_found", "Scheduler job not found")
            progress = JobProgressRecord.from_record(event.data.get("progress"))
            if progress is not None:
                row.progress = progress.to_record()
            if event.kind == STARTED_EVENT:
                row.state = "running"
            elif event.kind == PROGRESS_EVENT:
                if row.state in ACTIVE_JOB_STATES:
                    row.state = "running"
            elif event.kind == PAUSED_EVENT:
                row.state = "paused"
                row.error = (
                    str(event.data["error"])
                    if event.data.get("error")
                    else None
                    if "error" in event.data
                    else "Analysis index was paused"
                )
            elif event.kind == RESUMED_EVENT:
                row.state = "queued"
                row.error = None
            elif event.kind == FINISHED_EVENT:
                result = event.data.get("result")
                row.state = "failed" if result == "failed" else "succeeded"
                row.error = None if row.state == "succeeded" else str(event.data.get("error"))
                row.finished_at = utc_now()
            elif event.kind == FAILED_EVENT:
                row.state = "failed"
                row.error = str(event.data.get("error") or "Analysis index failed")
                row.finished_at = utc_now()
            elif event.kind == CANCELLED_EVENT:
                row.state = "cancelled"
                row.error = None
                row.finished_at = utc_now()
            else:
                raise DomainError("invalid_input", "Unknown analysis job event")
            unit.session.flush()
            return _job_value(row)

    def job(self, job_id: str) -> JobRecord:
        with self.units() as unit:
            row = unit.session.get(SchedulerJobRow, job_id)
            if row is None or row.kind != ANALYSIS_KIND:
                raise DomainError("not_found", "Scheduler job not found")
            return _job_value(row)

    def jobs(self) -> list[JobRecord]:
        with self.units() as unit:
            rows = unit.session.scalars(
                select(SchedulerJobRow)
                .where(
                    SchedulerJobRow.kind == ANALYSIS_KIND,
                    SchedulerJobRow.cleared_at.is_(None),
                )
                .order_by(SchedulerJobRow.created_at, SchedulerJobRow.id)
            )
            return [_job_value(row) for row in rows]

    def sweep(self) -> list[JobRecord]:
        with self.units() as unit:
            unit.analysis.requeue_running()
            rows = list(
                unit.session.scalars(
                    select(SchedulerJobRow).where(
                        SchedulerJobRow.kind == ANALYSIS_KIND,
                        SchedulerJobRow.state.in_(ACTIVE_JOB_STATES),
                    )
                )
            )
            message = "The analysis service restarted; resume the job to continue"
            for row in rows:
                row.state = "paused"
                row.error = message
            if rows:
                unit.session.execute(
                    update(AnalysisRunRow)
                    .where(
                        AnalysisRunRow.kind == "battery_index",
                        AnalysisRunRow.scheduler_job_id.in_([row.id for row in rows]),
                        AnalysisRunRow.state.in_(("queued", "running", "paused")),
                    )
                    .values(state="paused", error=message)
                )
            unit.session.flush()
            return [_job_value(row) for row in rows]


class AnalysisIndexExecutor:
    kind = ANALYSIS_KIND

    def __init__(self, analysis: Any) -> None:
        self.analysis = analysis

    def launch(self, claim: Claim) -> list[JobEvent]:
        payload = claim.payload
        try:
            self.analysis.enqueue_index(
                payload.get("source_ids"),
                force=bool(payload.get("force")),
                job_id=claim.job.id,
            )
            self.analysis.resume()
        except Exception:
            logger.exception("Failed to start analysis index job %s", claim.job.id)
            return [JobEvent(FAILED_EVENT, {"error": "Analysis index could not start"})]
        return [
            JobEvent(
                STARTED_EVENT,
                {"progress": progress_from_status(self.analysis.index_status()).to_record()},
            )
        ]

    def observe(self, job: JobRecord, resources: NodeResources) -> JobObservation:
        status = self.analysis.index_status()
        progress = progress_from_status(status)
        if status["state"] == "paused":
            return JobObservation(
                events=(
                    JobEvent(
                        PAUSED_EVENT,
                        {
                            "progress": progress.to_record(),
                            "error": status.get("error") or "Analysis index was paused",
                        },
                    ),
                )
            )
        if status["queued"] == 0 and status["active"] == 0:
            return JobObservation(
                events=(
                    JobEvent(
                        FINISHED_EVENT,
                        {"result": "succeeded", "progress": progress.to_record()},
                    ),
                )
            )
        return JobObservation(
            events=(JobEvent(PROGRESS_EVENT, {"progress": progress.to_record()}),)
        )

    def stop(self, job: JobRecord, stage: str) -> None:
        self.analysis.cancel_index()

    def collect(self, job: JobRecord, *, terminal: bool) -> None:
        return None

    def progress(self, job: JobRecord) -> JobProgressRecord | None:
        return progress_from_status(self.analysis.index_status())

    def pause(self, job: JobRecord) -> list[JobEvent]:
        self.analysis.pause()
        return [
            JobEvent(
                PAUSED_EVENT,
                {
                    "progress": progress_from_status(self.analysis.index_status()).to_record(),
                    "error": None,
                },
            )
        ]

    def resume(self, job: JobRecord) -> list[JobEvent]:
        self.analysis.resume()
        return [JobEvent(RESUMED_EVENT, {})]

    def cancel(self, job: JobRecord) -> list[JobEvent]:
        progress = progress_from_status(self.analysis.index_status())
        self.analysis.cancel_index()
        return [JobEvent(CANCELLED_EVENT, {"progress": progress.to_record()})]
