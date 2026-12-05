"""Transactional scheduler protocol, including serial queue reservation."""

from datetime import UTC, datetime, timedelta
from pathlib import PurePosixPath
from uuid import uuid4

from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from batteryland.common.errors import DomainError
from batteryland.db.contracts import Record
from batteryland.db.models import (
    ExecutionEventRow,
    ExecutionRow,
    ExperimentRow,
    QueueSequenceRow,
    ResourceSnapshotRow,
    SchedulerJobRow,
    WorkerNodeRow,
    utc_now,
)
from batteryland.experiments.input_repository import SqlValidatedInputRepository
from batteryland.experiments.repository import SqlExperimentRepository
from batteryland.experiments.scheduler.contracts import ACTIVE_JOB_STATES, LIVE_JOB_STATES
from batteryland.experiments.states import ACTIVE_STATES


def job_value(row: SchedulerJobRow) -> Record:
    return {
        "id": row.id,
        "kind": row.kind,
        "state": row.state,
        "force": bool(row.force),
        "requested_source_ids": row.requested_source_ids,
        "progress": row.progress,
        "error": row.error,
        "created_at": row.created_at,
        "started_at": row.started_at,
        "finished_at": row.finished_at,
    }


class SqlWorkerRepository:
    def __init__(self, session: Session) -> None:
        self.session = session
        self.experiments = SqlExperimentRepository(session)
        self.inputs = SqlValidatedInputRepository(session)

    def heartbeat(self, node_id: str, resources: Record) -> Record:
        timestamp = utc_now()
        node = self.session.get(WorkerNodeRow, node_id)
        if node is None:
            node = WorkerNodeRow(id=node_id, last_seen_at=timestamp, resources=resources)
            self.session.add(node)
        else:
            node.last_seen_at = timestamp
            node.resources = resources
        self.session.flush()
        self.session.add(ResourceSnapshotRow(node_id=node_id, resources=resources))
        cutoff = (datetime.now(UTC) - timedelta(hours=24)).isoformat()
        self.session.execute(
            delete(ResourceSnapshotRow).where(ResourceSnapshotRow.created_at < cutoff)
        )
        return {"id": node_id, "last_seen_at": timestamp, "resources": resources}

    def nodes(self) -> list[Record]:
        return [
            {"id": row.id, "last_seen_at": row.last_seen_at, "resources": row.resources}
            for row in self.session.scalars(select(WorkerNodeRow).order_by(WorkerNodeRow.id))
        ]

    def claim(
        self,
        identity: str,
        revision: int,
        node_id: str,
        device: str,
        request_id: str,
        max_jobs_per_gpu: int,
        min_free_bytes: int,
    ) -> tuple[Record, bool]:
        # SQLite obtains its single writer lock before the capacity read.
        self.session.execute(
            update(QueueSequenceRow)
            .where(QueueSequenceRow.id == 1)
            .values(value=QueueSequenceRow.value)
        )
        header = self.experiments.get(identity)
        execution = self.session.get(ExecutionRow, identity)
        if execution is None:
            raise DomainError("not_found", "Execution is not queued")
        if execution.claim_request_id == request_id and execution.owner_node == node_id:
            return self._claim_record(identity, execution), False
        if header["state"] != "queued" or header["revision"] != revision:
            raise DomainError("conflict", "Execution was already claimed or changed")
        node = self.session.get(WorkerNodeRow, node_id)
        if node is None or datetime.fromisoformat(node.last_seen_at) < datetime.now(
            UTC
        ) - timedelta(seconds=30):
            raise DomainError("conflict", "Worker resource heartbeat is stale")
        gpu = next(
            (
                item
                for item in node.resources.get("gpus", [])
                if f"cuda:{item.get('cuda_index')}" == device
            ),
            None,
        )
        if (
            gpu is None
            or not isinstance(gpu.get("free_bytes"), int)
            or gpu["free_bytes"] < min_free_bytes
        ):
            raise DomainError("unsupported_device", "Selected GPU is not available")
        requested = execution.requested_device
        if requested != "auto" and requested != device:
            raise DomainError("unsupported_device", "Explicit CUDA device cannot be remapped")
        # Re-verify the plan against the persisted execution ledger, never the
        # heartbeat snapshot, so two admissions in one pass cannot oversubscribe.
        occupied = self.session.scalar(
            select(func.count())
            .select_from(ExecutionRow)
            .join(ExperimentRow, ExperimentRow.id == ExecutionRow.experiment_id)
            .where(
                ExperimentRow.state.in_(ACTIVE_STATES),
                ExecutionRow.effective_device == device,
            )
        )
        if (occupied or 0) >= max_jobs_per_gpu:
            raise DomainError("conflict", "Selected GPU has no free slot")
        self.inputs.get(identity)
        token = str(uuid4())
        execution.claim_request_id = request_id
        execution.claim_token = token
        execution.owner_node = node_id
        execution.effective_device = device
        self.session.flush()
        if not self.experiments.transition(identity, {"queued"}, "starting", {}):
            raise DomainError("conflict", "Execution claim lost")
        return self._claim_record(identity, execution), True

    def _claim_record(self, identity: str, execution: ExecutionRow) -> Record:
        return {
            "experiment_id": identity,
            "intent_id": execution.intent_id,
            "claim_token": execution.claim_token,
            "node_id": execution.owner_node,
            "requested_device": execution.requested_device,
            "resolved_device": execution.effective_device,
            "input": self.inputs.get(identity),
            "state": self.experiments.get(identity)["state"],
            "revision": self.experiments.get(identity)["revision"],
            "stop_requested_at": execution.stop_requested_at,
            "actual_device": execution.actual_device,
            "actual_gpu_uuid": execution.actual_gpu_uuid,
        }

    def active(self, node_id: str) -> list[Record]:
        rows = self.session.scalars(
            select(ExecutionRow)
            .join(ExperimentRow)
            .where(
                ExecutionRow.owner_node == node_id,
                ExperimentRow.state.in_(ACTIVE_STATES),
            )
        )
        return [self._claim_record(row.experiment_id, row) for row in rows]

    def ensure_owner(self, identity: str, claim_token: str) -> None:
        row = self.session.get(ExecutionRow, identity)
        if row is None or row.claim_token != claim_token:
            raise DomainError("conflict", "Execution ownership token differs")

    def event(
        self,
        identity: str,
        event_id: str,
        claim_token: str,
        expected_revision: int,
        kind: str,
        data: Record,
    ) -> Record:
        execution = self.session.get(ExecutionRow, identity)
        if execution is None or execution.claim_token != claim_token:
            raise DomainError("conflict", "Execution ownership token differs")
        if self.session.get(ExecutionEventRow, (identity, event_id)) is not None:
            return self.experiments.get(identity)
        header = self.experiments.get(identity)
        stopped_during_start = (
            kind == "started"
            and header["state"] == "stopping"
            and header["revision"] == expected_revision + 1
            and execution.stop_requested_at is not None
            and execution.receipt is None
        )
        if header["revision"] != expected_revision and not stopped_during_start:
            raise DomainError("conflict", "Execution revision has changed")
        state = header["state"]
        fields: Record = {}
        if kind == "started":
            if state not in {"starting", "stopping"} or not isinstance(data.get("receipt"), dict):
                raise DomainError("conflict", "Only a starting execution can report a start")
            receipt = data["receipt"]
            if (
                receipt.get("experiment_id") != identity
                or receipt.get("intent_id") != execution.intent_id
            ):
                raise DomainError(
                    "integration_precondition_failed", "Process receipt identity differs"
                )
            directory_ref = receipt.get("directory_ref")
            if (
                not isinstance(directory_ref, str)
                or not directory_ref
                or PurePosixPath(directory_ref).is_absolute()
                or ".." in PurePosixPath(directory_ref).parts
            ):
                raise DomainError(
                    "integration_precondition_failed", "Process output directory is invalid"
                )
            fields = {
                "receipt": receipt,
                "started_at": receipt.get("started_at", utc_now()),
                "prepared": {"directory_ref": directory_ref},
            }
            target = "running" if state == "starting" else "stopping"
        elif kind == "finished":
            if state not in {"starting", "running", "stopping"}:
                raise DomainError("conflict", "Execution cannot finish from its current state")
            result = data.get("result")
            if result not in {"succeeded", "failed", "stopped"}:
                raise DomainError("invalid_input", "Unknown terminal result")
            target = result
            fields = {"exit_code": data.get("exit_code")}
        elif kind == "uncertain":
            if state not in {"starting", "running", "stopping"}:
                raise DomainError("conflict", "Execution cannot be reconciled from its state")
            target = "needs_reconciliation"
            fields = {
                "error": {
                    "error": "uncertain",
                    "message": str(data.get("reason", "Process identity is uncertain")),
                }
            }
        elif kind == "device_observed":
            if state not in {"running", "stopping"} or execution.receipt is None:
                raise DomainError("conflict", "Only a running process can report device evidence")
            node = self.session.get(WorkerNodeRow, execution.owner_node)
            pid = execution.receipt.get("pid")
            gpu = (
                next(
                    (
                        item
                        for item in node.resources.get("gpus", [])
                        if f"cuda:{item.get('cuda_index')}" == execution.effective_device
                        and item.get("uuid") == data.get("gpu_uuid")
                    ),
                    None,
                )
                if node
                else None
            )
            if (
                not isinstance(pid, int)
                or gpu is None
                or not isinstance(gpu.get("process_pids"), list)
                or pid not in gpu["process_pids"]
            ):
                raise DomainError(
                    "integration_precondition_failed", "GPU process evidence is missing"
                )
            target = state
            fields = {
                "actual_device": execution.effective_device,
                "actual_gpu_uuid": gpu["uuid"],
            }
        else:
            raise DomainError("invalid_input", "Unknown execution event")
        if target == state:
            self.experiments.update_execution(identity, fields)
        elif not self.experiments.transition(identity, {state}, target, fields):
            raise DomainError("conflict", "Execution state changed concurrently")
        self.session.add(
            ExecutionEventRow(
                experiment_id=identity,
                event_id=event_id,
                kind=kind,
                claim_token=claim_token,
            )
        )
        self.session.flush()
        return self.experiments.get(identity)

    def occupancy(self) -> dict[str, int]:
        """Active training jobs grouped by the device they were assigned to."""
        rows = self.session.execute(
            select(ExecutionRow.effective_device, func.count())
            .join(ExperimentRow, ExperimentRow.id == ExecutionRow.experiment_id)
            .where(
                ExperimentRow.state.in_(ACTIVE_STATES),
                ExecutionRow.effective_device.is_not(None),
            )
            .group_by(ExecutionRow.effective_device)
        )
        return {device: count for device, count in rows if device is not None}

    def _serialize_job_writer(self) -> None:
        # Make the write first so SQLite serializes concurrent callers before
        # they read whether a live job already exists.
        self.session.execute(
            sqlite_insert(QueueSequenceRow)
            .values(id=1, value=0)
            .on_conflict_do_nothing(index_elements=[QueueSequenceRow.id])
        )
        self.session.execute(
            update(QueueSequenceRow)
            .where(QueueSequenceRow.id == 1)
            .values(value=QueueSequenceRow.value)
        )

    def start_analysis_index(
        self, source_ids: list[str] | None, force: bool = False
    ) -> tuple[Record, bool]:
        """Create an index job, or return the live one that already exists."""
        self._serialize_job_writer()
        live = self.live_analysis_index()
        if live is not None:
            return live, False
        row = SchedulerJobRow(
            kind="analysis_index",
            state="queued",
            force=force,
            requested_source_ids=source_ids,
        )
        self.session.add(row)
        self.session.flush()
        return job_value(row), True

    def jobs(self) -> list[Record]:
        rows = self.session.scalars(
            select(SchedulerJobRow).order_by(SchedulerJobRow.created_at, SchedulerJobRow.id)
        )
        return [job_value(row) for row in rows]

    def job(self, identity: str) -> Record:
        row = self.session.get(SchedulerJobRow, identity)
        if row is None:
            raise DomainError("not_found", "Scheduler job not found")
        return job_value(row)

    def live_analysis_index(self) -> Record | None:
        row = self.session.scalar(
            select(SchedulerJobRow)
            .where(
                SchedulerJobRow.kind == "analysis_index",
                SchedulerJobRow.state.in_(LIVE_JOB_STATES),
            )
            .order_by(SchedulerJobRow.created_at)
            .limit(1)
        )
        return job_value(row) if row is not None else None

    def update_job(self, identity: str, state: str, fields: Record) -> Record:
        row = self.session.get(SchedulerJobRow, identity)
        if row is None:
            raise DomainError("not_found", "Scheduler job not found")
        row.state = state
        for key, value in fields.items():
            setattr(row, key, value)
        if state in {"succeeded", "failed", "cancelled"} and row.finished_at is None:
            row.finished_at = utc_now()
        self.session.flush()
        return job_value(row)

    def sweep_jobs(self) -> list[Record]:
        """Pause jobs that were mid-flight when the service stopped."""
        rows = list(
            self.session.scalars(
                select(SchedulerJobRow).where(SchedulerJobRow.state.in_(ACTIVE_JOB_STATES))
            )
        )
        for row in rows:
            row.state = "paused"
            row.error = "The analysis service restarted; resume the job to continue"
        self.session.flush()
        return [job_value(row) for row in rows]
