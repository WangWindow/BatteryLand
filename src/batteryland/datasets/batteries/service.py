"""On-demand battery analysis orchestration for the platform API.

The API process never unpickles a cell file. It fingerprints or enqueues work and a
small pool of background threads runs short-lived worker subprocesses, with
on-demand requests prioritized ahead of a bulk index build.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from pathlib import Path

from batteryland.app.config import DEFAULT_ANALYSIS_WORKERS, clamp_analysis_workers
from batteryland.common.errors import DomainError
from batteryland.common.file_contracts import SourceFiles
from batteryland.datasets.batteries.pipeline.indexing import AnalysisIndexing
from batteryland.datasets.batteries.pipeline.preparation import AnalysisPreparation
from batteryland.datasets.batteries.pipeline.queue import (
    STORAGE_RETRIES,
    STORAGE_RETRY_SECONDS,
    AnalysisJobs,
    AnalysisQueue,
)
from batteryland.datasets.batteries.pipeline.storage import AnalysisStorage
from batteryland.datasets.batteries.pipeline.tasks import AnalysisTask
from batteryland.datasets.batteries.pipeline.worker_runner import WorkerRunner
from batteryland.datasets.batteries.reading.labels import DatasetLabelResolver
from batteryland.datasets.batteries.store.queries import AnalysisQueries
from batteryland.datasets.descriptor import DatasetDescriptors
from batteryland.db.contracts import Record, UnitOfWorkFactory
from batteryland.providers.data_formats import ProviderDataFormats
from batteryland.storage.roots import StorageRoots

LOGGER = logging.getLogger(__name__)


class AnalysisService:
    """Serve battery analyses and cycle projections from the platform identities."""

    def __init__(
        self,
        units: UnitOfWorkFactory,
        files: SourceFiles,
        *,
        source_roots: dict[str, Path],
        formats: ProviderDataFormats,
        data_dir: Path,
        descriptors: DatasetDescriptors | None = None,
        runner: WorkerRunner | None = None,
        wait_seconds: float = 20.0,
        timeout_seconds: float = 900.0,
        memory_limit_bytes: int = 8 * 1024**3,
        workers: int = DEFAULT_ANALYSIS_WORKERS,
    ) -> None:
        self.units = units
        self.files = files
        self.source_roots = source_roots
        self.descriptors = descriptors or DatasetDescriptors(source_roots, formats)
        self.labels = DatasetLabelResolver(self.descriptors, formats)
        self.runner = runner or WorkerRunner(
            StorageRoots(data_dir).analysis_tasks,
            timeout_seconds=timeout_seconds,
            memory_limit_bytes=memory_limit_bytes,
        )
        self.wait_seconds = wait_seconds
        self.workers = clamp_analysis_workers(workers)
        self.queue = AnalysisQueue(self.workers, self._execute)
        self.jobs = AnalysisJobs()
        self.preparation = AnalysisPreparation(
            units,
            files,
            source_roots,
            self.labels,
            self.queue,
            wait_seconds,
        )
        self.storage = AnalysisStorage(units, self.preparation, self.jobs)
        self.indexing = AnalysisIndexing(
            units,
            source_roots,
            self.labels,
            self.queue,
            self.jobs,
        )
        self.queries = AnalysisQueries(units, self.preparation, self.queue, wait_seconds)

    # Lifecycle ---------------------------------------------------------------

    def start(self) -> None:
        self.queue.start()

    def close(self) -> None:
        self.queue.close(self.runner.stop)

    def _execute(self, task: AnalysisTask) -> None:
        try:
            result = self.runner.run(task.request)
            self._apply_with_retry(task, result)
        except DomainError as exc:
            if not self.queue.stopping:
                self._handle_storage_error(task, exc)
        except Exception as exc:
            if not self.queue.stopping:
                LOGGER.warning("Battery analysis task failed: %s", exc)
                task.error = str(exc)
                self.storage.record_failure(task, str(exc))

    def _apply(self, task: AnalysisTask, result: Record) -> None:
        self.storage.apply(task, result)

    def _apply_with_retry(self, task: AnalysisTask, result: Record) -> None:
        """Persist a worker result, retrying while SQLite reports a locked database.

        Raises:
            DomainError: The storage error of the last attempt, when it is not a lock
                or the retries are exhausted.
        """
        for attempt in range(STORAGE_RETRIES + 1):
            try:
                self._apply(task, result)
                return
            except DomainError as exc:
                if exc.symbol != "storage_busy" or attempt == STORAGE_RETRIES:
                    raise
                LOGGER.warning(
                    "Battery analysis storage is busy for %s; retry %s of %s",
                    task.request.get("file_name"),
                    attempt + 1,
                    STORAGE_RETRIES,
                )
                if self.queue.wait_stopped(STORAGE_RETRY_SECONDS * (attempt + 1)):
                    raise

    def _handle_storage_error(self, task: AnalysisTask, error: DomainError) -> None:
        """Fail one task on a storage error and pause a broken index.

        A locked database is transient and has already been retried. Any other
        storage failure, such as a missing column, would mark every queued battery
        as failed within seconds, so the index pauses and reports the cause until
        an operator resumes it.
        """
        cause = str(error.__cause__ or error)[:300]
        LOGGER.error(
            "Battery analysis storage failed for %s: %s: %s",
            task.request.get("file_name"),
            error.message,
            cause,
        )
        task.error = error.message
        self.storage.record_failure(task, error.message)
        if error.symbol == "storage_busy":
            return
        self.queue.set_storage_error(f"{error.message} ({cause})")
        self.queue.pause()

    def _enqueue(
        self,
        key: tuple,
        request: Record,
        *,
        priority: int,
        battery_id: str | None = None,
        job_id: str | None = None,
    ) -> AnalysisTask:
        return self.queue.enqueue(
            key,
            request,
            priority=priority,
            battery_id=battery_id,
            job_id=job_id,
        )

    # Queue -------------------------------------------------------------------

    def index_status(self) -> Record:
        return self.indexing.status()

    def pause(self) -> Record:
        return self.indexing.pause()

    def resume(self) -> Record:
        return self.indexing.resume()

    def cancel_index(self) -> Record:
        return self.indexing.cancel()

    def enqueue_index(
        self,
        source_ids: Sequence[str] | None = None,
        *,
        force: bool = False,
        job_id: str | None = None,
    ) -> Record:
        return self.indexing.enqueue(source_ids, force=force, job_id=job_id)

    # Analysis ----------------------------------------------------------------

    def summary(self, battery_id: str) -> Record:
        return self.queries.summary(battery_id)

    def cycles(
        self,
        battery_id: str,
        start: int,
        end: int | None,
        max_points: int | None = None,
    ) -> tuple[str, Record]:
        return self.queries.cycles(battery_id, start, end, max_points)

    def samples(self, battery_id: str, cycle: int) -> tuple[str, Record]:
        return self.queries.samples(battery_id, cycle)

    def incremental_capacity(
        self, battery_id: str, cycle: int, phase: str | None
    ) -> tuple[str, Record]:
        return self.queries.incremental_capacity(battery_id, cycle, phase)

    # Trajectories ------------------------------------------------------------

    def create_trajectory_page(
        self,
        battery_ids: Sequence[str],
        limit: int,
        max_points: int | None = None,
    ) -> Record:
        return self.queries.create_trajectory_page(battery_ids, limit, max_points)

    def default_trajectory_page(self, limit: int, max_points: int | None = None) -> Record:
        return self.queries.default_trajectory_page(limit, max_points)

    def trajectory_page(
        self,
        cursor: str,
        limit: int,
        max_points: int | None = None,
    ) -> Record:
        return self.queries.trajectory_page(cursor, limit, max_points)
