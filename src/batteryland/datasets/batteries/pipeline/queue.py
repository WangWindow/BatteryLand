"""The in-process analysis queue, its worker threads and the current job scope."""

from __future__ import annotations

import heapq
import threading
from collections.abc import Callable
from uuid import uuid4

from batteryland.datasets.batteries.pipeline.tasks import AnalysisTask
from batteryland.db.contracts import Record

STORAGE_RETRIES = 3
STORAGE_RETRY_SECONDS = 1.0


class AnalysisJobs:
    """Scope of the current or most recent index job.

    ``None`` means this process has not started one; membership and totals live
    in storage.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._key: str | None = None

    @property
    def current(self) -> str | None:
        with self._lock:
            return self._key

    def begin(self, job_id: str | None) -> tuple[str, bool]:
        """Return the job scope to record, and whether the pointer changed.

        A caller-supplied job id is stable across a resume, so its stored
        membership is kept. A direct enqueue always starts a fresh scope, which
        keeps a recheck from inheriting an earlier run's finished members.
        """
        with self._lock:
            if job_id is not None and job_id == self._key:
                return job_id, False
            scope = job_id if job_id is not None else f"direct:{uuid4()}"
            self._key = scope
            return scope, True

    def clear(self) -> None:
        with self._lock:
            self._key = None


class AnalysisQueue:
    """Priority queue, pause state and worker threads for analysis tasks."""

    def __init__(self, workers: int, execute: Callable[[AnalysisTask], None]) -> None:
        self.workers = workers
        self._execute = execute
        self._lock = threading.RLock()
        self._condition = threading.Condition(self._lock)
        self._heap: list[tuple[int, int, AnalysisTask]] = []
        self._pending: dict[tuple, AnalysisTask] = {}
        self._sequence = 0
        self._paused = False
        self._storage_error: str | None = None
        self._stopped = threading.Event()
        self._threads: list[threading.Thread] = []
        self._active: dict[int, Record] = {}

    @property
    def stopping(self) -> bool:
        return self._stopped.is_set()

    def wait_stopped(self, seconds: float) -> bool:
        return self._stopped.wait(seconds)

    def start(self) -> None:
        with self._lock:
            if any(thread.is_alive() for thread in self._threads):
                return
            self._stopped.clear()
            threads = [
                threading.Thread(
                    target=self._work,
                    name=f"battery-analysis-{index}",
                    daemon=True,
                )
                for index in range(self.workers)
            ]
            self._threads = threads
        for thread in threads:
            thread.start()

    def close(self, stop: Callable[[], None]) -> None:
        self._stopped.set()
        with self._condition:
            self._condition.notify_all()
        stop()
        for thread in self._threads:
            thread.join(timeout=5)

    def _work(self) -> None:
        worker_id = threading.get_ident()
        while True:
            task = self._take()
            if task is None:
                return
            with self._lock:
                self._active[worker_id] = {
                    "battery_id": task.battery_id,
                    "action": task.request.get("action"),
                    "file_name": task.request.get("file_name"),
                }
            try:
                self._execute(task)
            finally:
                with self._condition:
                    task.finished = True
                    self._pending.pop(task.key, None)
                    self._active.pop(worker_id, None)
                    task.event.set()
                    self._condition.notify_all()

    def _take(self) -> AnalysisTask | None:
        with self._condition:
            while not self._stopped.is_set():
                while self._paused and not self._stopped.is_set():
                    self._condition.wait(0.25)
                while self._heap:
                    _, _, task = heapq.heappop(self._heap)
                    if task.started or task.finished:
                        continue
                    if self._pending.get(task.key) is not task:
                        continue
                    task.started = True
                    return task
                self._condition.wait(0.25)
        return None

    def enqueue(
        self,
        key: tuple,
        request: Record,
        *,
        priority: int,
        battery_id: str | None = None,
        job_id: str | None = None,
    ) -> AnalysisTask:
        with self._condition:
            existing = self._pending.get(key)
            if existing is not None:
                if job_id is not None:
                    existing.job_id = job_id
                if priority < existing.priority and not existing.started:
                    existing.priority = priority
                    heapq.heappush(self._heap, (priority, existing.sequence, existing))
                    self._condition.notify_all()
                return existing
            self._sequence += 1
            task = AnalysisTask(
                key=key,
                request=request,
                priority=priority,
                sequence=self._sequence,
                battery_id=battery_id,
                job_id=job_id,
            )
            self._pending[key] = task
            heapq.heappush(self._heap, (priority, task.sequence, task))
            self._condition.notify_all()
            return task

    def has_pending(self, key: tuple) -> bool:
        with self._lock:
            return key in self._pending

    def pending(self, key: tuple) -> AnalysisTask | None:
        with self._lock:
            return self._pending.get(key)

    def is_active(self, battery_id: str) -> bool:
        with self._lock:
            return any(record.get("battery_id") == battery_id for record in self._active.values())

    def discard_all(self) -> None:
        with self._condition:
            self._heap.clear()
            self._pending.clear()
            self._condition.notify_all()

    def pause(self) -> None:
        with self._condition:
            self._paused = True
            self._condition.notify_all()

    def resume(self) -> None:
        with self._condition:
            self._paused = False
            self._storage_error = None
            self._condition.notify_all()

    def set_storage_error(self, message: str) -> None:
        with self._lock:
            self._storage_error = message

    def snapshot(self, current_job: Callable[[], str | None]) -> Record:
        # Snapshot memory first, then let the caller read storage. A worker
        # commits its result before it drops out of ``_active``, so when this
        # snapshot sees no active task the following read cannot miss a
        # just-finished one.
        with self._lock:
            active_records = list(self._active.values())
            return {
                "job": current_job(),
                "live_pending": len(self._pending),
                "active_records": active_records,
                "paused": self._paused,
                "storage_error": self._storage_error,
                "active_analyze": sum(
                    1 for record in active_records if record.get("action") == "analyze"
                ),
                "memory_waiting": sum(
                    1
                    for task in self._pending.values()
                    if not task.started
                    and not task.finished
                    and task.request.get("action") != "analyze"
                ),
            }
