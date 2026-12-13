"""Training executor: isolated process launch, observation, stop and outputs."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from batteryland.common.errors import DomainError
from batteryland.common.processes import belongs_to_process_group
from batteryland.experiments.artifacts.service import ArtifactService
from batteryland.experiments.results.service import ResultService
from batteryland.experiments.training.runs import StartCommand
from batteryland.experiments.training.training_store import TrainingJobStore
from batteryland.scheduler.contract import (
    FINISHED_EVENT,
    STARTED_EVENT,
    UNCERTAIN_EVENT,
    Claim,
    GpuResources,
    JobEvent,
    JobObservation,
    JobProgressRecord,
    JobRecord,
    NodeResources,
)
from batteryland.scheduler.states import TRAIN_KIND

if TYPE_CHECKING:
    from batteryland.experiments.training.runs import TrainingRunService

logger = logging.getLogger(__name__)


def _gpu_evidence(
    resources: NodeResources, device: str | None, pid: object, pgid: object
) -> tuple[GpuResources, int] | None:
    """Find the GPU that this run's supervised process or one of its children uses.

    An ordinary training run is itself the CUDA process.  A federated room
    controller is not: each client runner is a child in the controller's process
    group, so the PID in NVML is not the receipt PID.  Either form is evidence
    that the job is actually running on its assigned device.
    """
    for item in resources.gpus:
        if f"cuda:{item.cuda_index}" != device or item.process_pids is None:
            continue
        if isinstance(pid, int) and pid in item.process_pids:
            return item, pid
        if isinstance(pgid, int):
            for child in item.process_pids:
                if belongs_to_process_group(child, pgid):
                    return item, child
    return None


class TrainingJobExecutor:
    kind = TRAIN_KIND

    def __init__(
        self,
        training: TrainingRunService,
        results: ResultService,
        artifacts: ArtifactService,
        store: TrainingJobStore,
    ) -> None:
        self.training = training
        self.results = results
        self.artifacts = artifacts
        self.store = store

    def _prepare_receipt(self, identity: str) -> dict[str, Any] | None:
        """Read the journal receipt the service wrote before spawning the process."""
        reader = getattr(self.training, "prepare_receipt", None)
        if reader is None:
            return None
        try:
            return reader(identity)
        except Exception:
            # The process is already running; reconciliation can fill the row later.
            logger.exception("Failed to read the prepare receipt for experiment %s", identity)
            return None

    def launch(self, claim: Claim) -> list[JobEvent]:
        identity = claim.job.id
        current = self.store.job(identity)
        if current.state == "stopping":
            return [
                JobEvent(
                    FINISHED_EVENT,
                    {"result": "stopped", "exit_code": None},
                )
            ]
        original = claim.payload["input"]
        try:
            process = self.training.start(
                StartCommand(
                    experiment_id=identity,
                    intent_id=str(claim.payload["intent_id"]),
                    resolved_device=claim.allocation.device,
                    config_text=original["config_text"],
                    split_text=original["split_text"],
                    split_id=original["split_id"],
                    split_version=original["split_version"],
                    receipt=original["receipt"],
                    checkpoint_id=original.get("checkpoint_id"),
                )
            )
        except Exception as exc:
            # A failed start may have launched a process. Observe once; never call start again.
            try:
                process = self.training.status(identity)["receipt"]
            except Exception:
                return [JobEvent(UNCERTAIN_EVENT, {"reason": str(exc)})]
        return [
            JobEvent(
                STARTED_EVENT,
                {"receipt": process, "prepare_receipt": self._prepare_receipt(identity)},
            )
        ]

    def observe(self, job: JobRecord, resources: NodeResources) -> JobObservation:
        identity = job.id
        try:
            current = self.training.status(identity)
        except DomainError as exc:
            if job.state in {"starting", "stopping"}:
                return JobObservation(events=(JobEvent(UNCERTAIN_EVENT, {"reason": exc.message}),))
            return JobObservation(error=exc.message)
        observation = current["observation"]
        if not observation.get("identity_matches"):
            return JobObservation(
                events=(
                    JobEvent(
                        UNCERTAIN_EVENT,
                        {"reason": "Process identity cannot be verified"},
                    ),
                )
            )
        if job.state == "starting":
            return JobObservation(
                events=(
                    JobEvent(
                        STARTED_EVENT,
                        {
                            "receipt": current["receipt"],
                            "prepare_receipt": self._prepare_receipt(identity),
                        },
                    ),
                )
            )
        if observation["alive"]:
            try:
                self.collect(job, terminal=False)
            except Exception:
                logger.exception("Failed to collect live outputs for experiment %s", identity)
            events: list[JobEvent] = []
            if job.payload.get("actual_device") is None:
                pid = current["receipt"].get("pid")
                pgid = current["receipt"].get("pgid")
                evidence = _gpu_evidence(resources, job.assigned_device, pid, pgid)
                if evidence is not None:
                    gpu, evidence_pid = evidence
                    events.append(
                        JobEvent(
                            "device_observed",
                            {"gpu_uuid": gpu.uuid, "pid": evidence_pid, "pgid": pgid},
                        )
                    )
            return JobObservation(events=tuple(events), alive=True)
        code = observation.get("exit_code")
        status = observation.get("provider_status")
        if code == 0 or status == "completed":
            result = "succeeded"
        elif job.state == "stopping":
            result = "stopped"
        elif code is not None or status in {"failed", "interrupted"}:
            result = "failed"
        else:
            return JobObservation(
                events=(JobEvent(UNCERTAIN_EVENT, {"reason": "No terminal process evidence"}),)
            )
        try:
            self.collect(job, terminal=True)
        except Exception:
            logger.exception("Failed to collect final outputs for experiment %s", identity)
        if result == "succeeded":
            try:
                self.artifacts.register_run_checkpoint(identity)
            except Exception:
                logger.exception("Failed to register the checkpoint bundle for %s", identity)
        return JobObservation(
            events=(JobEvent(FINISHED_EVENT, {"result": result, "exit_code": code}),),
            alive=False,
        )

    def stop(self, job: JobRecord, stage: str) -> None:
        self.training.stop(job.id, stage)

    def collect(self, job: JobRecord, *, terminal: bool) -> None:
        identity = job.id
        output = self.training.outputs(identity)
        for artifact in output["artifacts"]:
            kind = artifact.get("kind")
            if kind == "metrics":
                self.results.ingest_external_metrics(identity, artifact)
            elif kind == "result" and terminal:
                self.results.ingest_external_result(identity, artifact)
            elif kind in {"checkpoint", "config", "file", "status", "input_manifest"}:
                if artifact.get("sha256"):
                    self.artifacts.register_execution_artifact(identity, artifact)

    def progress(self, job: JobRecord) -> JobProgressRecord | None:
        rounds = self.results.round_progress(job.id)
        if rounds is None:
            return None
        done, total = rounds
        # ``epoch`` in a federated metrics row is the round number; report rounds
        # against the configured round count, never local epochs.
        return JobProgressRecord(analyzed=done, total=total, extra={"unit": "round"})

    def _unsupported(self) -> None:
        raise DomainError(
            "unsupported_capability", "Training jobs are stopped by the experiment workflow"
        )

    def pause(self, job: JobRecord) -> list[JobEvent]:
        self._unsupported()
        return []

    def resume(self, job: JobRecord) -> list[JobEvent]:
        self._unsupported()
        return []

    def cancel(self, job: JobRecord) -> list[JobEvent]:
        self._unsupported()
        return []
