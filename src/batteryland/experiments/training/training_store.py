"""Training execution store adapter for the generic scheduler contract.

The executions table, claim tokens, receipts and reconciliation states are
training concepts, so they stay in the experiments package.  This adapter owns
the transactional claim and the mapping from experiment records to the
scheduler's transport-neutral job records.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import PurePosixPath
from uuid import uuid4

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from batteryland.common.errors import DomainError
from batteryland.common.time import utc_now
from batteryland.db.contracts import Record, UnitOfWorkFactory
from batteryland.db.models import (
    ExecutionEventRow,
    ExecutionRow,
    ExperimentQueryRow,
    ExperimentRow,
    QueueSequenceRow,
    WorkerNodeRow,
)
from batteryland.experiments.records.experiments import SqlExperimentRepository, experiment_header
from batteryland.experiments.records.inputs import SqlValidatedInputRepository
from batteryland.experiments.records.states import ACTIVE_STATES
from batteryland.scheduler.contract import (
    Allocation,
    Claim,
    JobEvent,
    JobProgressRecord,
    JobRecord,
    ResourceRequest,
)
from batteryland.scheduler.states import EXPERIMENT_STATES, TRAIN_KIND

TRAIN_JOB_STATES = EXPERIMENT_STATES


def _error_message(value: object) -> str | None:
    if isinstance(value, dict):
        message = value.get("message") or value.get("error")
        return str(message) if message is not None else None
    return str(value) if value is not None else None


class TrainingJobStore:
    kind = TRAIN_KIND

    def __init__(self, units: UnitOfWorkFactory) -> None:
        self.units = units

    @staticmethod
    def _record_to_job(record: Record, execution: ExecutionRow | None = None) -> JobRecord:
        value = record.get("execution") or {}
        detail = record.get("_execution") or {}
        queue_order = (
            execution.queue_order
            if execution is not None
            else value.get("queue_order", detail.get("queue_order", 0))
        )
        return JobRecord(
            id=str(record["id"]),
            kind=TRAIN_KIND,
            state=str(record["state"]),
            request=ResourceRequest(
                kind=TRAIN_KIND,
                requested_device=str(record.get("requested_device") or "auto"),
                slots=1,
                min_free_bytes=0,
                priority=0,
                queue_order=queue_order if isinstance(queue_order, int) else 0,
            ),
            name=str(record.get("name") or ""),
            created_at=str(record.get("created_at") or ""),
            assigned_device=record.get("effective_device"),
            started_at=value.get("started_at") or detail.get("started_at"),
            finished_at=value.get("finished_at") or detail.get("finished_at"),
            progress=JobProgressRecord.from_record(record.get("progress")),
            error=_error_message(value.get("error") or detail.get("error")),
            revision=int(record.get("revision") or 0),
            claim_token=(
                execution.claim_token if execution is not None else record.get("claim_token")
            ),
            payload={
                "intent_id": execution.intent_id if execution is not None else None,
                "stop_requested_at": (
                    execution.stop_requested_at if execution is not None else None
                ),
                "actual_device": (
                    execution.actual_device
                    if execution is not None
                    else record.get("actual_device")
                ),
                "actual_gpu_uuid": (
                    execution.actual_gpu_uuid
                    if execution is not None
                    else record.get("actual_gpu_uuid")
                ),
                "execution": value,
                "collection": record.get("collection"),
            },
        )

    def _job_for_identity(
        self, session: Session, identity: str, experiments: SqlExperimentRepository | None = None
    ) -> JobRecord:
        repository = experiments or SqlExperimentRepository(session)
        header = repository.get(identity)
        execution = session.get(ExecutionRow, identity)
        return self._record_to_job(header, execution)

    def enqueue(self, request: ResourceRequest, payload: Record) -> JobRecord:
        raise DomainError(
            "unsupported_capability",
            "Training jobs are enqueued by the validated experiment workflow",
        )

    def queued(self) -> list[JobRecord]:
        with self.units() as unit:
            return [
                self._record_to_job(record) for record in unit.experiments.executions({"queued"})
            ]

    def occupancy(self) -> dict[str, int]:
        with self.units() as unit:
            rows = unit.session.execute(
                select(ExecutionRow.effective_device, func.count())
                .join(ExperimentRow, ExperimentRow.id == ExecutionRow.experiment_id)
                .where(
                    ExperimentRow.state.in_(ACTIVE_STATES),
                    ExecutionRow.effective_device.is_not(None),
                )
                .group_by(ExecutionRow.effective_device)
            )
            return {device: count for device, count in rows if device is not None}

    def claim(
        self,
        job: JobRecord,
        allocation: Allocation,
        max_jobs_per_gpu: int,
        min_free_bytes: int,
    ) -> Claim:
        # SQLite obtains its single writer lock before the capacity read.
        with self.units() as unit:
            session = unit.session
            experiments = SqlExperimentRepository(session)
            inputs = SqlValidatedInputRepository(session)
            session.execute(
                update(QueueSequenceRow)
                .where(QueueSequenceRow.id == 1)
                .values(value=QueueSequenceRow.value)
            )
            header = experiments.get(job.id)
            execution = session.get(ExecutionRow, job.id)
            if execution is None:
                raise DomainError("not_found", "Execution is not queued")
            if (
                execution.claim_request_id == allocation.lease_id
                and execution.owner_node == allocation.node_id
            ):
                return self._claim(inputs, job.id, execution, allocation, header)
            if header["state"] != "queued" or header["revision"] != job.revision:
                raise DomainError("conflict", "Execution was already claimed or changed")
            node = session.get(WorkerNodeRow, allocation.node_id)
            if node is None or datetime.fromisoformat(node.last_seen_at) < datetime.now(
                UTC
            ) - timedelta(seconds=30):
                raise DomainError("conflict", "Worker resource heartbeat is stale")
            gpu = next(
                (
                    item
                    for item in node.resources.get("gpus", [])
                    if f"cuda:{item.get('cuda_index')}" == allocation.device
                ),
                None,
            )
            floor = max(min_free_bytes, job.request.min_free_bytes)
            if (
                gpu is None
                or not isinstance(gpu.get("free_bytes"), int)
                or gpu["free_bytes"] < floor
            ):
                raise DomainError("unsupported_device", "Selected GPU is not available")
            requested = header["requested_device"]
            if requested != "auto" and requested != allocation.device:
                raise DomainError("unsupported_device", "Explicit CUDA device cannot be remapped")
            # Re-verify the plan against the persisted execution ledger, never the
            # heartbeat snapshot, so two admissions in one pass cannot oversubscribe.
            occupied = session.scalar(
                select(func.count())
                .select_from(ExecutionRow)
                .join(ExperimentRow, ExperimentRow.id == ExecutionRow.experiment_id)
                .where(
                    ExperimentRow.state.in_(ACTIVE_STATES),
                    ExecutionRow.effective_device == allocation.device,
                )
            )
            if (occupied or 0) >= max_jobs_per_gpu:
                raise DomainError("conflict", "Selected GPU has no free slot")
            inputs.get(job.id)
            token = str(uuid4())
            execution.claim_request_id = allocation.lease_id
            execution.claim_token = token
            execution.owner_node = allocation.node_id
            execution.effective_device = allocation.device
            session.flush()
            if not experiments.transition(job.id, {"queued"}, "starting", {}):
                raise DomainError("conflict", "Execution claim lost")
            header = experiments.get(job.id)
            return self._claim(inputs, job.id, execution, allocation, header)

    def _claim(
        self,
        inputs: SqlValidatedInputRepository,
        identity: str,
        execution: ExecutionRow,
        allocation: Allocation,
        header: Record,
    ) -> Claim:
        input_value = inputs.get(identity)
        return Claim(
            job=self._record_to_job(header, execution),
            allocation=allocation,
            token=str(execution.claim_token),
            revision=int(header["revision"]),
            payload={
                "input": input_value,
                "intent_id": execution.intent_id,
                "stop_requested_at": execution.stop_requested_at,
                "state": header["state"],
            },
        )

    def active(self, node_id: str) -> list[JobRecord]:
        with self.units() as unit:
            rows = unit.session.execute(
                select(ExperimentRow, ExperimentQueryRow, ExecutionRow)
                .join(ExecutionRow, ExecutionRow.experiment_id == ExperimentRow.id)
                .outerjoin(ExperimentQueryRow, ExperimentQueryRow.experiment_id == ExperimentRow.id)
                .where(
                    ExecutionRow.owner_node == node_id,
                    ExperimentRow.state.in_(ACTIVE_STATES),
                )
                .order_by(ExecutionRow.queue_order, ExperimentRow.id)
            )
            return [
                self._record_to_job(
                    experiment_header(row, query, execution),
                    execution,
                )
                for row, query, execution in rows
            ]

    def apply_event(self, job: JobRecord, event: JobEvent) -> JobRecord:
        identity = job.id
        token = job.claim_token
        if token is None:
            raise DomainError("conflict", "Execution ownership token is missing")
        with self.units() as unit:
            session = unit.session
            experiments = SqlExperimentRepository(session)
            execution = session.get(ExecutionRow, identity)
            if execution is None or execution.claim_token != token:
                raise DomainError("conflict", "Execution ownership token differs")
            event_id = event.event_id or str(uuid4())
            if session.get(ExecutionEventRow, (identity, event_id)) is not None:
                return self._job_for_identity(session, identity, experiments)
            header = experiments.get(identity)
            stopped_during_start = (
                event.kind == "started"
                and header["state"] == "stopping"
                and header["revision"] == job.revision + 1
                and execution.stop_requested_at is not None
                and execution.receipt is None
            )
            if header["revision"] != job.revision and not stopped_during_start:
                raise DomainError("conflict", "Execution revision has changed")
            state = header["state"]
            fields: Record = {}
            if event.kind == "started":
                if state not in {"starting", "stopping"} or not isinstance(
                    event.data.get("receipt"), dict
                ):
                    raise DomainError("conflict", "Only a starting execution can report a start")
                receipt = event.data["receipt"]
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
                prepare_receipt = event.data.get("prepare_receipt")
                if prepare_receipt is not None:
                    if (
                        not isinstance(prepare_receipt, dict)
                        or prepare_receipt.get("experiment_id") != identity
                        or prepare_receipt.get("intent_id") != execution.intent_id
                        or prepare_receipt.get("directory_ref") != directory_ref
                    ):
                        raise DomainError(
                            "integration_precondition_failed",
                            "Prepare receipt differs from the process receipt",
                        )
                    fields["prepare_receipt"] = prepare_receipt
                target = "running" if state == "starting" else "stopping"
            elif event.kind == "finished":
                if state not in {"starting", "running", "stopping"}:
                    raise DomainError("conflict", "Execution cannot finish from its current state")
                result = event.data.get("result")
                if result not in {"succeeded", "failed", "stopped"}:
                    raise DomainError("invalid_input", "Unknown terminal result")
                target = result
                fields = {"exit_code": event.data.get("exit_code")}
            elif event.kind == "uncertain":
                if state not in {"starting", "running", "stopping"}:
                    raise DomainError("conflict", "Execution cannot be reconciled from its state")
                target = "needs_reconciliation"
                fields = {
                    "error": {
                        "error": "uncertain",
                        "message": str(event.data.get("reason", "Process identity is uncertain")),
                    }
                }
            elif event.kind == "device_observed":
                if state not in {"running", "stopping"} or execution.receipt is None:
                    raise DomainError(
                        "conflict", "Only a running process can report device evidence"
                    )
                node = session.get(WorkerNodeRow, execution.owner_node)
                pid = execution.receipt.get("pid")
                evidence_pid = event.data.get("pid", pid)
                evidence_pgid = event.data.get("pgid")
                gpu = (
                    next(
                        (
                            item
                            for item in node.resources.get("gpus", [])
                            if f"cuda:{item.get('cuda_index')}" == execution.effective_device
                            and item.get("uuid") == event.data.get("gpu_uuid")
                        ),
                        None,
                    )
                    if node
                    else None
                )
                same_group = evidence_pid == pid or (
                    isinstance(evidence_pgid, int)
                    and evidence_pgid == execution.receipt.get("pgid")
                )
                if (
                    not isinstance(evidence_pid, int)
                    or gpu is None
                    or not isinstance(gpu.get("process_pids"), list)
                    or evidence_pid not in gpu["process_pids"]
                    or not same_group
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
                experiments.update_execution(identity, fields)
            elif not experiments.transition(identity, {state}, target, fields):
                raise DomainError("conflict", "Execution state changed concurrently")
            session.add(
                ExecutionEventRow(
                    experiment_id=identity,
                    event_id=event_id,
                    kind=event.kind,
                    claim_token=token,
                )
            )
            session.flush()
            return self._job_for_identity(session, identity, experiments)

    def job(self, job_id: str) -> JobRecord:
        with self.units() as unit:
            session = unit.session
            experiments = SqlExperimentRepository(session)
            return self._job_for_identity(session, job_id, experiments)

    def jobs(self) -> list[JobRecord]:
        with self.units() as unit:
            return [
                self._record_to_job(record)
                for record in unit.experiments.executions(TRAIN_JOB_STATES)
            ]

    def sweep(self) -> list[JobRecord]:
        return []
