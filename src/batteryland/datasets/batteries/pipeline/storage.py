"""Store worker results in the analysis tables and settle job membership."""

from __future__ import annotations

import logging

from batteryland.datasets.batteries.audit.quality import valid_discharge_points
from batteryland.datasets.batteries.contract import SCHEMA_VERSION
from batteryland.datasets.batteries.pipeline.preparation import AnalysisPreparation
from batteryland.datasets.batteries.pipeline.queue import AnalysisJobs
from batteryland.datasets.batteries.pipeline.tasks import AnalysisTask, file_stamp
from batteryland.datasets.batteries.pipeline.worker_runner import WorkerFailure
from batteryland.db.contracts import Record, UnitOfWorkFactory

# Keep the pre-split logger name so moved log records stay byte-identical.
LOGGER = logging.getLogger("batteryland.datasets.analysis.service")


class AnalysisStorage:
    """Apply one finished worker result, or record why it could not be applied."""

    def __init__(
        self,
        units: UnitOfWorkFactory,
        preparation: AnalysisPreparation,
        jobs: AnalysisJobs,
    ) -> None:
        self.units = units
        self.preparation = preparation
        self.jobs = jobs

    def apply(self, task: AnalysisTask, result: Record) -> None:
        if result.get("status") == "failed":
            raise WorkerFailure(str(result.get("error") or "Worker reported a failure"))
        action = task.request.get("action")
        if action == "analyze":
            self._store_analysis(task, result)
        elif action in {"samples", "incremental"}:
            self._store_cycle(task, result)
        else:
            raise WorkerFailure(f"Unexpected worker action: {action!r}")

    def task_job(self, task: AnalysisTask) -> tuple[str, str] | None:
        """Membership to record when this task finishes.

        A task that outlived a cancel or a replacement job no longer belongs to
        the current scope, so it must not resurrect that scope's counters.
        """
        current = self.jobs.current
        if task.job_id is None or task.job_id != current:
            return None
        return task.job_id, "done"

    def _store_analysis(self, task: AnalysisTask, result: Record) -> None:
        battery_id = task.battery_id
        if battery_id is None:
            raise WorkerFailure("Analyze task has no battery identity")
        _, _, path = self.preparation.target(battery_id)
        stamp = file_stamp(path)
        content_sha256 = result.get("content_sha256")
        if not isinstance(content_sha256, str) or len(content_sha256) != 64:
            raise WorkerFailure("Worker returned no content digest")
        job = self.task_job(task)
        if stamp != task.request.get("file_stamp"):
            with self.units() as unit:
                unit.analysis.save_status(
                    battery_id,
                    content_sha256=None,
                    file_stamp=stamp,
                    state="failed",
                    error="Source file changed while it was being analyzed",
                    job=job,
                )
            return
        numbers = (result.get("cycles") or {}).get("number") or []
        with self.units() as unit:
            unit.analysis.save_analysis(
                {
                    "content_sha256": content_sha256,
                    "schema_version": result.get("schema_version", SCHEMA_VERSION),
                    "status": "ready",
                    "metadata": result.get("metadata") or {},
                    "cycles": result.get("cycles") or {},
                    "trajectory": result.get("trajectory") or {},
                    "details": {
                        "protocol": result.get("protocol") or {},
                        "flags": result.get("flags") or [],
                        "integrity": result.get("integrity") or {},
                    },
                    "cycle_min": min(numbers) if numbers else None,
                    "cycle_max": max(numbers) if numbers else None,
                    "first_discharge_ah": result.get("first_discharge_ah"),
                    "nominal_window_ah": result.get("nominal_window_ah"),
                    "cycle_count": result.get("cycle_count", 0),
                    "valid_discharge_points": valid_discharge_points(result.get("cycles") or {}),
                }
            )
            unit.analysis.save_status(
                battery_id,
                content_sha256=content_sha256,
                file_stamp=stamp,
                state="ready",
                job=job,
            )

    def _store_cycle(self, task: AnalysisTask, result: Record) -> None:
        kind, content_sha256, params_hash, cycle = task.key
        if result.get("content_sha256") != content_sha256:
            raise WorkerFailure("Source content changed while the cycle was being read")
        with self.units() as unit:
            unit.analysis.save_cycle_cache(content_sha256, kind, params_hash, cycle, result)

    def record_failure(self, task: AnalysisTask, message: str) -> None:
        if task.key[0] != "analyze" or task.battery_id is None:
            return
        try:
            with self.units() as unit:
                unit.analysis.save_status(
                    task.battery_id,
                    content_sha256=None,
                    file_stamp=task.request.get("file_stamp"),
                    state="failed",
                    error=message,
                    job=self.task_job(task),
                )
        except Exception:
            LOGGER.exception("Failed to record a battery analysis failure")
