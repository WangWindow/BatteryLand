"""On-demand battery analysis orchestration for the platform API.

The API process never unpickles a cell file. It fingerprints or enqueues work and a
small pool of background threads runs short-lived worker subprocesses, with
on-demand requests prioritized ahead of a bulk index build.
"""

from __future__ import annotations

import hashlib
import heapq
import json
import logging
import os
import signal
import subprocess
import sys
import threading
import time
from collections import OrderedDict
from collections.abc import Sequence
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import IO
from uuid import uuid4

from batteryland.common.capabilities import require_process_groups, require_resource_limits
from batteryland.common.errors import DomainError
from batteryland.common.file_contracts import SourceFiles
from batteryland.common.storage import require_within
from batteryland.config import DEFAULT_ANALYSIS_WORKERS, clamp_analysis_workers
from batteryland.datasets.analysis.audits import valid_discharge_points
from batteryland.datasets.analysis.downsample import downsample_series
from batteryland.datasets.analysis.labels import DatasetLabelResolver
from batteryland.datasets.analysis.rules import MAX_SAMPLE_POINTS, SCHEMA_VERSION
from batteryland.datasets.descriptor import DatasetDescriptors
from batteryland.db.contracts import Record, UnitOfWorkFactory
from batteryland.provider.data_formats import ProviderDataFormats

LOGGER = logging.getLogger(__name__)

ON_DEMAND = 0
BULK = 1
SAMPLE_PARAMS = {"max_points": MAX_SAMPLE_POINTS}
INCREMENTAL_PARAMS = {"algorithm": 1}
TRAJECTORY_REQUEST_LIMIT = 64
STORAGE_RETRIES = 3
STORAGE_RETRY_SECONDS = 1.0
OUTPUT_TAIL_BYTES = 16 * 1024
OUTPUT_TAIL_CHARS = 2000


def _rounded_relative(values: Sequence[float | int | None]) -> list[float | int | None]:
    """Round percent capacities to three decimals; leave integers and gaps alone."""
    return [round(value, 3) if isinstance(value, float) else value for value in values]


def _trajectory_points(
    points: object, max_points: int | None
) -> tuple[object, dict[str, int | bool] | None]:
    """Round relative capacities and optionally downsample a trajectory series."""
    if not isinstance(points, dict):
        return points, None
    cycle = points.get("cycle")
    relative = points.get("relative")
    if not isinstance(cycle, list) or not isinstance(relative, list):
        return points, None
    result = dict(points)
    rounded_relative = _rounded_relative(relative)
    result["relative"] = rounded_relative
    if len(cycle) != len(relative) or max_points is None:
        return result, None
    sampled, metadata = downsample_series([cycle, rounded_relative], max_points, primary=1)
    result["cycle"] = sampled[0]
    result["relative"] = sampled[1]
    return result, metadata


class WorkerFailure(RuntimeError):
    """The worker subprocess failed or exceeded its hard timeout."""


def _stamp(path: Path) -> list[int]:
    stat = path.stat()
    return [stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns]


def _drain(stream: IO[bytes] | None, output: bytearray) -> None:
    """Keep only the end of a worker's output so a chatty worker never blocks."""
    if stream is None:
        return
    try:
        while chunk := stream.read(16 * 1024):
            output.extend(chunk)
            if len(output) > OUTPUT_TAIL_BYTES:
                del output[:-OUTPUT_TAIL_BYTES]
    except OSError, ValueError:
        pass
    finally:
        stream.close()


def _output_tail(reader: threading.Thread, output: bytearray) -> str:
    """Return the end of the worker's output once its pipe has closed."""
    reader.join(timeout=2.0)
    if reader.is_alive():
        return ""
    return bytes(output).decode("utf-8", errors="replace")[-OUTPUT_TAIL_CHARS:]


def _params_hash(params: Record) -> str:
    encoded = json.dumps(params, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(encoded).hexdigest()[:16]


class WorkerRunner:
    """Run one worker subprocess per task with a process-group timeout.

    ``run`` is safe to call from several threads: temp files are per call and all
    live processes are tracked so ``stop`` can terminate every process group. The
    worker's output is kept in memory and returned with a failure, so a task
    leaves no file behind.
    """

    def __init__(
        self,
        work_dir: Path,
        *,
        timeout_seconds: float,
        memory_limit_bytes: int,
        python: str | None = None,
    ) -> None:
        self.work_dir = work_dir
        self.work_dir.mkdir(parents=True, exist_ok=True)
        # Earlier releases left one log file per task behind.
        for stale in self.work_dir.glob("task-*.log"):
            stale.unlink(missing_ok=True)
        self.timeout_seconds = timeout_seconds
        self.memory_limit_bytes = memory_limit_bytes
        self.python = python or sys.executable
        self._lock = threading.Lock()
        self._processes: set[subprocess.Popen[bytes]] = set()
        self._stopping = threading.Event()

    def run(self, request: Record) -> Record:
        require_process_groups()
        require_resource_limits()
        identity = uuid4().hex
        request_path = self.work_dir / f"task-{identity}.json"
        result_path = request_path.with_suffix(".result.json")
        payload = dict(request) | {
            "result": str(result_path),
            "memory_limit": self.memory_limit_bytes,
        }
        request_path.write_text(json.dumps(payload, ensure_ascii=False), "utf-8")
        output = bytearray()
        process = subprocess.Popen(
            [self.python, "-m", "batteryland.datasets.analysis.worker", str(request_path)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        reader = threading.Thread(target=_drain, args=(process.stdout, output), daemon=True)
        reader.start()
        with self._lock:
            self._processes.add(process)
        if self._stopping.is_set():
            self._kill_group(process)
        try:
            process.wait(timeout=self.timeout_seconds)
        except subprocess.TimeoutExpired as exc:
            self._kill_group(process)
            tail = _output_tail(reader, output)
            request_path.unlink(missing_ok=True)
            result_path.unlink(missing_ok=True)
            raise WorkerFailure(
                f"Analysis worker exceeded {self.timeout_seconds:.0f} seconds"
                + (f"; {tail}" if tail else "")
            ) from exc
        finally:
            with self._lock:
                self._processes.discard(process)
        tail = _output_tail(reader, output)
        try:
            result = json.loads(result_path.read_text("utf-8"))
        except (OSError, ValueError) as exc:
            raise WorkerFailure(
                f"Worker produced no result: {exc}" + (f"; {tail}" if tail else "")
            ) from exc
        finally:
            request_path.unlink(missing_ok=True)
            result_path.unlink(missing_ok=True)
        if process.returncode != 0:
            error = result.get("error") if isinstance(result, dict) else None
            message = str(error or f"Worker exited with {process.returncode}")
            raise WorkerFailure(message + (f"; {tail}" if tail else ""))
        if not isinstance(result, dict):
            raise WorkerFailure("Worker result is not a JSON object")
        return result

    def stop(self) -> None:
        self._stopping.set()
        for _ in range(50):
            with self._lock:
                processes = list(self._processes)
            if not processes:
                return
            for process in processes:
                self._kill_group(process)
            time.sleep(0.01)

    @staticmethod
    def _kill_group(process: subprocess.Popen[bytes]) -> None:
        try:
            os.killpg(os.getpgid(process.pid), signal.SIGKILL)
        except ProcessLookupError, PermissionError:
            pass


@dataclass
class AnalysisTask:
    key: tuple
    request: Record
    priority: int
    sequence: int
    battery_id: str | None = None
    job_id: str | None = None
    event: threading.Event = field(default_factory=threading.Event)
    started: bool = False
    finished: bool = False
    error: str | None = None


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
            data_dir / "analysis" / "tasks",
            timeout_seconds=timeout_seconds,
            memory_limit_bytes=memory_limit_bytes,
        )
        self.wait_seconds = wait_seconds
        self.workers = clamp_analysis_workers(workers)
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
        self._trajectory_requests: OrderedDict[str, list[str]] = OrderedDict()
        # Scope of the current or most recent index job. ``None`` means this
        # process has not started one; membership and totals live in storage.
        self._job_key: str | None = None

    # Lifecycle ---------------------------------------------------------------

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

    def close(self) -> None:
        self._stopped.set()
        with self._condition:
            self._condition.notify_all()
        self.runner.stop()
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
                result = self.runner.run(task.request)
                self._apply_with_retry(task, result)
            except DomainError as exc:
                if not self._stopped.is_set():
                    self._handle_storage_error(task, exc)
            except Exception as exc:
                if not self._stopped.is_set():
                    LOGGER.warning("Battery analysis task failed: %s", exc)
                    task.error = str(exc)
                    self._record_failure(task, str(exc))
            finally:
                with self._condition:
                    task.finished = True
                    self._pending.pop(task.key, None)
                    self._active.pop(worker_id, None)
                    task.event.set()
                    self._condition.notify_all()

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
                if self._stopped.wait(STORAGE_RETRY_SECONDS * (attempt + 1)):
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
        self._record_failure(task, error.message)
        if error.symbol == "storage_busy":
            return
        with self._lock:
            self._storage_error = f"{error.message} ({cause})"
        with self._condition:
            self._paused = True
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

    # Queue -------------------------------------------------------------------

    def _enqueue(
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

    # Status ------------------------------------------------------------------

    def index_status(self) -> Record:
        # Snapshot memory first, then read storage. A worker commits its result
        # before it drops out of ``_active``, so when the snapshot sees no active
        # task the following read cannot miss a just-finished one.
        with self._lock:
            live_pending = len(self._pending)
            active_records = list(self._active.values())
            active = len(active_records)
            paused = self._paused
            storage_error = self._storage_error
            workers = self.workers
            job_key = self._job_key
            active_analyze = sum(
                1 for record in active_records if record.get("action") == "analyze"
            )
            memory_waiting = sum(
                1
                for task in self._pending.values()
                if not task.started
                and not task.finished
                and task.request.get("action") != "analyze"
            )
        with self.units() as unit:
            counts = unit.analysis.counts()
            scope = job_key
            if scope is None:
                # A restart loses the in-memory scope; the persisted pointer keeps
                # the paused job's real counters visible to the API.
                resolve = getattr(unit.analysis, "current_job_id", None)
                scope = resolve() if resolve is not None else None
            job = None
            if scope is not None:
                progress = unit.analysis.job_progress(scope)
                job = {
                    "total": progress["total"],
                    "done": progress["done"],
                    "up_to_date": progress["up_to_date"],
                }
        state = "paused" if paused else ("running" if live_pending else "idle")
        # Analyze tasks always have a stored status row, so the queue length comes
        # from storage and is stable mid-enqueue and after a restart. Only live
        # cycle projections (which have no status row) are added from memory, and
        # running analyze tasks are removed from the wait.
        queued = max(0, int(counts.get("queued", 0)) - active_analyze) + memory_waiting
        current = dict(active_records[0]) if active_records else None
        active_files = [
            str(record["file_name"]) for record in active_records if record.get("file_name")
        ]
        error = storage_error
        return {
            "state": state,
            "queued": queued,
            "active": active,
            "active_files": active_files,
            "workers": workers,
            "total": counts["total"],
            "analyzed": counts["analyzed"],
            "failed": counts["failed"],
            "pending": max(0, counts["total"] - counts["analyzed"] - counts["failed"]),
            "current": current,
            "error": error,
            "job": job,
        }

    def pause(self) -> Record:
        with self._condition:
            self._paused = True
            self._condition.notify_all()
        return self.index_status()

    def resume(self) -> Record:
        with self._condition:
            self._paused = False
            self._storage_error = None
            self._condition.notify_all()
        return self.index_status()

    def cancel_index(self) -> Record:
        """Drop every queued index task; already-running workers finish normally.

        Queued status markers left behind by the cancelled job are settled so a
        later normal recheck does not rebuild batteries that are already current.
        The job's membership and the current-job pointer are cleared in the same
        transaction, so a restart can never resurrect their counters.
        """
        with self._condition:
            self._heap.clear()
            self._pending.clear()
            self._condition.notify_all()
        with self._lock:
            scope = self._job_key
        for attempt in range(STORAGE_RETRIES + 1):
            try:
                with self.units() as unit:
                    if scope is None:
                        scope = unit.analysis.current_job_id()
                    if scope is not None:
                        pending = unit.analysis.pending_members(scope)
                        self._settle_cancelled(unit, set(pending))
                        unit.analysis.clear_job(scope)
                        unit.analysis.set_current_job(None)
                break
            except DomainError as exc:
                if exc.symbol != "storage_busy" or attempt == STORAGE_RETRIES:
                    LOGGER.warning("Could not settle cancelled analysis statuses: %s", exc)
                    break
                time.sleep(STORAGE_RETRY_SECONDS * (attempt + 1))
        with self._lock:
            self._job_key = None
        return self.index_status()

    @staticmethod
    def _settle_cancelled(unit, battery_ids: set[str]) -> None:
        """Restore or drop queued markers that no task will ever finish."""
        if not battery_ids:
            return
        statuses = unit.analysis.statuses(sorted(battery_ids))
        queued = [status for status in statuses.values() if status["state"] == "queued"]
        if not queued:
            return
        ready = unit.analysis.ready_content_shas()
        restore: list[Record] = []
        drop: list[str] = []
        for status in queued:
            digest = status["content_sha256"]
            if digest and digest in ready:
                restore.append(
                    {
                        "battery_id": status["battery_id"],
                        "content_sha256": digest,
                        "file_stamp": status["file_stamp"],
                        "state": "ready",
                        "error": None,
                    }
                )
            else:
                drop.append(status["battery_id"])
        unit.analysis.save_statuses(restore)
        unit.analysis.delete_for_batteries(drop)

    def _begin_job(self, job_id: str | None) -> tuple[str, bool]:
        """Return the job scope to record, and whether the pointer changed.

        A caller-supplied job id is stable across a resume, so its stored
        membership is kept. A direct enqueue always starts a fresh scope, which
        keeps a recheck from inheriting an earlier run's finished members.
        """
        with self._lock:
            if job_id is not None and job_id == self._job_key:
                return job_id, False
            scope = job_id if job_id is not None else f"direct:{uuid4()}"
            self._job_key = scope
            return scope, True

    def enqueue_index(
        self,
        source_ids: Sequence[str] | None = None,
        *,
        force: bool = False,
        job_id: str | None = None,
    ) -> Record:
        """Queue every in-scope battery that is missing, stale, changed.

        With ``force`` every battery whose file exists is queued and given a task,
        even when its stored analysis is current. Analysis rows are never loaded
        here: one light query yields the content digests that are ready at the
        current schema version.
        """
        scope, switched = self._begin_job(job_id)
        with self.units() as unit:
            if switched:
                unit.analysis.set_current_job(scope)
            targets = unit.analysis.targets(list(source_ids) if source_ids is not None else None)
            statuses = unit.analysis.statuses([item["battery_id"] for item in targets])
            ready = set() if force else unit.analysis.ready_content_shas()
        writes: list[Record] = []
        queued: list[tuple[Record, Path, list[int]]] = []
        for target in targets:
            battery_id = target["battery_id"]
            root = self.source_roots.get(target["root_alias"])
            if root is None:
                continue
            path = root / target["relative_key"]
            existing = statuses.get(battery_id)
            member = existing is not None and existing.get("job_id") == scope
            try:
                stamp = _stamp(path)
            except OSError:
                writes.append(
                    {
                        "battery_id": battery_id,
                        "content_sha256": None,
                        "file_stamp": None,
                        "state": "missing",
                        "error": "Source file is unavailable",
                        # A battery that was already a member keeps its place so a
                        # restart does not silently shrink the job's true total.
                        "job_id": existing.get("job_id") if member and existing else None,
                        "job_outcome": existing.get("job_outcome") if member and existing else None,
                    }
                )
                continue
            unchanged = existing is not None and existing["file_stamp"] == stamp
            if not force and unchanged:
                if existing["state"] == "ready" and existing["content_sha256"] in ready:
                    if member:
                        # Already settled by this job. A pending marker whose
                        # analysis finished but whose outcome write was lost is
                        # repaired instead of being counted as up to date.
                        if existing.get("job_outcome") not in {"done", "skipped"}:
                            writes.append(
                                {
                                    "battery_id": battery_id,
                                    "content_sha256": existing["content_sha256"],
                                    "file_stamp": stamp,
                                    "state": "ready",
                                    "error": None,
                                    "job_id": scope,
                                    "job_outcome": "done",
                                }
                            )
                        continue
                    writes.append(
                        {
                            "battery_id": battery_id,
                            "content_sha256": existing["content_sha256"],
                            "file_stamp": stamp,
                            "state": "ready",
                            "error": None,
                            "job_id": scope,
                            "job_outcome": "skipped",
                        }
                    )
                    continue
                if existing["state"] in {"queued", "running"}:
                    if not member:
                        writes.append(
                            {
                                "battery_id": battery_id,
                                "content_sha256": existing["content_sha256"],
                                "file_stamp": stamp,
                                "state": existing["state"],
                                "error": None,
                                "job_id": scope,
                                "job_outcome": "pending",
                            }
                        )
                    queued.append((target, path, stamp))
                    continue
            writes.append(
                {
                    "battery_id": battery_id,
                    "content_sha256": existing["content_sha256"] if unchanged else None,
                    "file_stamp": stamp,
                    "state": "queued",
                    "error": None,
                    "job_id": scope,
                    "job_outcome": "pending",
                }
            )
            queued.append((target, path, stamp))
        if writes:
            with self.units() as unit:
                unit.analysis.save_statuses(writes)
        for target, path, stamp in queued:
            self._enqueue_bulk(target, path, stamp, job_id=scope)
        return self.index_status()

    def _enqueue_bulk(
        self,
        target: Record,
        path: Path,
        stamp: Sequence[int],
        *,
        job_id: str | None = None,
    ) -> None:
        folder = PurePosixPath(target["relative_key"]).parent.name
        self._enqueue(
            ("analyze", target["battery_id"]),
            {
                "action": "analyze",
                "path": str(path),
                "root": str(self.source_roots[target["root_alias"]].resolve()),
                "source": target["root_alias"],
                "file_name": target["file_name"],
                "label": self.labels.label(
                    target["root_alias"],
                    folder,
                    target["file_name"],
                ),
                "file_stamp": list(stamp),
            },
            priority=BULK,
            battery_id=target["battery_id"],
            job_id=job_id,
        )

    # Analysis ----------------------------------------------------------------

    def _target(self, battery_id: str) -> tuple[Record, Record, Path]:
        with self.units() as unit:
            battery = unit.resources.get_battery(battery_id)
            source = unit.resources.get_source(battery["source_id"])
        root = self.source_roots.get(source["root_alias"])
        if root is None:
            raise DomainError("provider_unavailable", "Battery source root is not configured")
        resolved_root = root.resolve()
        path = (resolved_root / battery["relative_key"]).resolve()
        if not require_within(path, resolved_root):
            raise DomainError("invalid_input", "Battery path escapes its source root")
        return battery, source, path

    def _label(self, battery: Record, root_alias: str | None) -> float | None:
        folder = PurePosixPath(battery["relative_key"]).parent.name
        return self.labels.label(root_alias, folder, battery["file_name"])

    def _ready_analysis(self, battery_id: str, path: Path, stamp: list[int]):
        with self.units() as unit:
            status = unit.analysis.status(battery_id)
            if (
                status is not None
                and status["file_stamp"] == stamp
                and status["state"] == "ready"
                and status["content_sha256"]
            ):
                analysis = unit.analysis.analysis(status["content_sha256"])
                if (
                    analysis is not None
                    and analysis["status"] == "ready"
                    and analysis["schema_version"] == SCHEMA_VERSION
                ):
                    return analysis
        return None

    def _prepare_analysis(self, battery_id: str, *, use_fingerprint: bool) -> Record:
        battery, source, path = self._target(battery_id)
        label = self._label(battery, source["root_alias"])
        base = {
            "battery_id": battery_id,
            "source_id": battery["source_id"],
            "file_name": battery["file_name"],
            "label": label,
            "source": source,
        }
        if not path.is_file():
            with self.units() as unit:
                unit.analysis.save_status(
                    battery_id,
                    content_sha256=None,
                    file_stamp=None,
                    state="missing",
                    error="Source file is unavailable",
                )
            return base | {"state": "missing", "analysis": None, "error": None}
        stamp = _stamp(path)
        analysis = self._ready_analysis(battery_id, path, stamp)
        if analysis is not None:
            return base | {"state": "ready", "analysis": analysis, "error": None}
        with self.units() as unit:
            status = unit.analysis.status(battery_id)
        if status is not None and status["file_stamp"] == stamp and status["state"] == "failed":
            return base | {"state": "failed", "analysis": None, "error": status["error"]}
        if use_fingerprint:
            digest = self.files.fingerprint(source["root_alias"], battery["relative_key"])
            if digest:
                with self.units() as unit:
                    shared = unit.analysis.analysis(digest)
                    if (
                        shared is not None
                        and shared["status"] == "ready"
                        and shared["schema_version"] == SCHEMA_VERSION
                    ):
                        unit.analysis.save_status(
                            battery_id,
                            content_sha256=digest,
                            file_stamp=stamp,
                            state="ready",
                        )
                        return base | {"state": "ready", "analysis": shared, "error": None}
        key = ("analyze", battery_id)
        if key not in self._pending:
            # Write the queued marker before the task exists so it cannot overwrite
            # a ready result written by a fast worker in the meantime.
            with self.units() as unit:
                unit.analysis.save_status(
                    battery_id,
                    content_sha256=(
                        status["content_sha256"]
                        if status is not None and status["file_stamp"] == stamp
                        else None
                    ),
                    file_stamp=stamp,
                    state="queued",
                )
        self._enqueue(
            key,
            {
                "action": "analyze",
                "path": str(path),
                "root": str(self.source_roots[source["root_alias"]].resolve()),
                "source": source["root_alias"],
                "file_name": battery["file_name"],
                "label": label,
                "file_stamp": stamp,
            },
            priority=ON_DEMAND,
            battery_id=battery_id,
        )
        with self._lock:
            running = any(
                record.get("battery_id") == battery_id for record in self._active.values()
            )
        return base | {"state": "running" if running else "queued", "analysis": None, "error": None}

    def _prepare_analyses(self, battery_ids: Sequence[str]) -> list[Record]:
        """Prepare a batch of battery pages with a few bulk reads.

        The ready path never issues a query per battery: batteries, sources,
        statuses and the stored analyses of the candidates are loaded in bulk.
        Batteries that are not ready fall back to the single-battery path so they
        are queued exactly as before.
        """
        identities = list(battery_ids)
        with self.units() as unit:
            batteries = unit.resources.get_batteries(identities)
            statuses = unit.analysis.statuses(identities)
            sources = unit.resources.get_sources([battery["source_id"] for battery in batteries])
        by_id = {battery["id"]: battery for battery in batteries}
        stamps: dict[str, list[int]] = {}
        for battery_id, battery in by_id.items():
            source = sources.get(battery["source_id"]) or {}
            root = self.source_roots.get(source.get("root_alias", ""))
            if root is None:
                continue
            try:
                stamps[battery_id] = _stamp(root / battery["relative_key"])
            except OSError:
                continue
        digests: list[str] = []
        for battery_id, stamp in stamps.items():
            status = statuses.get(battery_id)
            if (
                status is not None
                and status["file_stamp"] == stamp
                and status["state"] == "ready"
                and status["content_sha256"]
            ):
                digests.append(status["content_sha256"])
        with self.units() as unit:
            analyses = unit.analysis.trajectory_analyses(digests)
        prepared: list[Record] = []
        for battery_id in identities:
            battery = by_id.get(battery_id)
            if battery is None:
                continue
            source = sources.get(battery["source_id"]) or {
                "id": battery["source_id"],
                "root_alias": "",
            }
            base = {
                "battery_id": battery_id,
                "source_id": battery["source_id"],
                "file_name": battery["file_name"],
                "label": self._label(battery, source.get("root_alias")),
                "source": source,
            }
            stamp = stamps.get(battery_id)
            status = statuses.get(battery_id)
            if stamp is not None and status is not None and status["file_stamp"] == stamp:
                digest = status["content_sha256"]
                analysis = analyses.get(digest) if digest else None
                if (
                    analysis is not None
                    and analysis["status"] == "ready"
                    and analysis["schema_version"] == SCHEMA_VERSION
                ):
                    prepared.append(base | {"state": "ready", "analysis": analysis, "error": None})
                    continue
                if status["state"] == "failed":
                    prepared.append(
                        base | {"state": "failed", "analysis": None, "error": status["error"]}
                    )
                    continue
            prepared.append(self._prepare_analysis(battery_id, use_fingerprint=True))
        return prepared

    def _await_analysis(self, prepared: Record, deadline: float | None) -> Record:
        if prepared["state"] not in {"queued", "running"}:
            return prepared
        if deadline is None:
            remaining = self.wait_seconds
        else:
            remaining = max(0.0, deadline - time.monotonic())
        key = ("analyze", prepared["battery_id"])
        task = self._pending.get(key)
        if task is None:
            # A persisted queued status without a live task may survive a restart.
            renewed = self._prepare_analysis(prepared["battery_id"], use_fingerprint=False)
            if renewed["state"] not in {"queued", "running"}:
                return renewed
            task = self._pending.get(key)
        if task is not None:
            task.event.wait(remaining)
        elif remaining:
            time.sleep(min(remaining, 0.1))
        _, _, path = self._target(prepared["battery_id"])
        if not path.is_file():
            return prepared | {"state": "missing", "error": None}
        stamp = _stamp(path)
        analysis = self._ready_analysis(prepared["battery_id"], path, stamp)
        if analysis is not None:
            return prepared | {"state": "ready", "analysis": analysis, "error": None}
        with self.units() as unit:
            status = unit.analysis.status(prepared["battery_id"])
        if status is not None and status["file_stamp"] == stamp:
            if status["state"] == "failed":
                return prepared | {"state": "failed", "error": status["error"]}
            if status["state"] in {"queued", "running"}:
                return prepared | {"state": status["state"], "error": None}
        error = task.error if task is not None and task.finished else None
        return prepared | {"state": "queued", "error": error}

    def _resolve_analysis(self, battery_id: str, deadline: float | None) -> Record:
        return self._await_analysis(
            self._prepare_analysis(battery_id, use_fingerprint=True), deadline
        )

    def _duplicate_count(self, content_sha256: str, battery_id: str) -> int:
        """Number of other linked battery rows that share this content digest."""
        with self.units() as unit:
            return unit.analysis.duplicate_count(content_sha256, battery_id)

    def summary(self, battery_id: str) -> Record:
        prepared = self._resolve_analysis(battery_id, time.monotonic() + self.wait_seconds)
        base = {
            "battery_id": prepared["battery_id"],
            "source_id": prepared["source_id"],
            "file_name": prepared["file_name"],
            "label": prepared["label"],
        }
        if prepared["state"] != "ready":
            return base | {"status": prepared["state"], "error": prepared["error"]}
        analysis = prepared["analysis"]
        numbers = (analysis["cycles"] or {}).get("number") or []
        return base | {
            "status": "ready",
            "content_sha256": analysis["content_sha256"],
            "cycle_count": analysis["cycle_count"],
            "cycle_min": analysis["cycle_min"]
            if analysis.get("cycle_min") is not None
            else (min(numbers) if numbers else None),
            "cycle_max": analysis["cycle_max"]
            if analysis.get("cycle_max") is not None
            else (max(numbers) if numbers else None),
            "first_discharge_ah": analysis["first_discharge_ah"],
            "nominal_window_ah": analysis["nominal_window_ah"],
            "metadata": analysis["metadata"],
            "trajectory": analysis["trajectory"],
            "duplicate_count": self._duplicate_count(analysis["content_sha256"], battery_id),
            "error": None,
        }

    def cycles(
        self,
        battery_id: str,
        start: int,
        end: int | None,
        max_points: int | None = None,
    ) -> tuple[str, Record]:
        prepared = self._resolve_analysis(battery_id, time.monotonic() + self.wait_seconds)
        if prepared["state"] == "failed":
            raise DomainError("conflict", prepared["error"] or "Battery analysis failed")
        if prepared["state"] == "missing":
            raise DomainError("not_found", "Battery source file is unavailable")
        if prepared["state"] != "ready":
            return "pending", {
                "battery_id": battery_id,
                "status": prepared["state"],
            }
        cycles = prepared["analysis"]["cycles"] or {}
        total = len(cycles.get("number") or [])
        if start < 0 or (end is not None and end < start):
            raise DomainError("invalid_input", "Cycle range is invalid")
        stop = total if end is None else min(end, total)
        number = (cycles.get("number") or [])[start:stop]
        discharge = (cycles.get("discharge_ah") or [])[start:stop]
        charge = (cycles.get("charge_ah") or [])[start:stop]
        page: Record = {
            "battery_id": battery_id,
            "start": start,
            "end": stop,
            "total": total,
            "number": number,
            "discharge_ah": discharge,
            "charge_ah": charge,
        }
        if max_points is not None:
            sampled, metadata = downsample_series(
                [number, discharge, charge], max_points, primary=1
            )
            page.update(
                {
                    "number": sampled[0],
                    "discharge_ah": sampled[1],
                    "charge_ah": sampled[2],
                    **metadata,
                }
            )
        return "ready", page

    def _cycle_projection(
        self,
        battery_id: str,
        cycle: int,
        *,
        kind: str,
        params: Record,
        request: Record,
    ) -> tuple[str, Record]:
        prepared = self._prepare_analysis(battery_id, use_fingerprint=True)
        if prepared["state"] == "failed":
            raise DomainError("conflict", prepared["error"] or "Battery analysis failed")
        if prepared["state"] == "missing":
            raise DomainError("not_found", "Battery source file is unavailable")
        prepared = self._await_analysis(prepared, time.monotonic() + self.wait_seconds)
        if prepared["state"] in {"queued", "running"}:
            return "pending", {"battery_id": battery_id, "status": prepared["state"]}
        if prepared["state"] != "ready":
            raise DomainError("conflict", prepared["error"] or "Battery analysis failed")
        analysis = prepared["analysis"]
        content_sha256 = analysis["content_sha256"]
        params_hash = _params_hash(params)
        with self.units() as unit:
            cached = unit.analysis.cycle_cache(content_sha256, kind, params_hash, cycle)
        if cached is not None:
            return "ready", cached["payload"]
        battery, source, path = self._target(battery_id)
        task = self._enqueue(
            (kind, content_sha256, params_hash, cycle),
            {
                "action": request["action"],
                "path": str(path),
                "root": str(self.source_roots[source["root_alias"]].resolve()),
                "index": cycle,
            }
            | {key: value for key, value in request.items() if key not in {"action", "index"}},
            priority=ON_DEMAND,
            battery_id=battery_id,
        )
        task.event.wait(self.wait_seconds)
        with self.units() as unit:
            cached = unit.analysis.cycle_cache(content_sha256, kind, params_hash, cycle)
        if cached is not None:
            return "ready", cached["payload"]
        if task.error:
            raise DomainError("conflict", task.error)
        return "pending", {"battery_id": battery_id, "status": "queued"}

    def samples(self, battery_id: str, cycle: int) -> tuple[str, Record]:
        return self._cycle_projection(
            battery_id,
            cycle,
            kind="samples",
            params=SAMPLE_PARAMS,
            request={"action": "samples", "index": cycle, "max_points": MAX_SAMPLE_POINTS},
        )

    def incremental_capacity(
        self, battery_id: str, cycle: int, phase: str | None
    ) -> tuple[str, Record]:
        state, payload = self._cycle_projection(
            battery_id,
            cycle,
            kind="incremental",
            params=INCREMENTAL_PARAMS,
            request={"action": "incremental", "index": cycle},
        )
        if state != "ready" or phase is None:
            return state, payload
        curve = payload.get(phase)
        if curve is None:
            raise DomainError("invalid_input", "Unknown incremental-capacity phase")
        return "ready", {
            "index": payload.get("index"),
            "number": payload.get("number"),
            "phase": phase,
            "method": payload.get("method"),
            phase: curve,
        }

    # Trajectories ------------------------------------------------------------

    def create_trajectory_page(
        self,
        battery_ids: Sequence[str],
        limit: int,
        max_points: int | None = None,
    ) -> Record:
        """Start a trajectory page for explicit identities or every ready analysis."""
        if battery_ids:
            with self.units() as unit:
                batteries = unit.resources.get_batteries(list(battery_ids))
            if len(batteries) != len(battery_ids):
                raise DomainError("not_found", "Some batteries are not indexed")
            identities = [battery["id"] for battery in batteries]
        else:
            with self.units() as unit:
                identities = unit.analysis.ready_identities()
        return self._start_trajectory_page(identities, limit, max_points)

    def default_trajectory_page(self, limit: int, max_points: int | None = None) -> Record:
        """Start a page over every battery with a ready analysis."""
        with self.units() as unit:
            identities = unit.analysis.ready_identities()
        return self._start_trajectory_page(identities, limit, max_points)

    def _start_trajectory_page(
        self,
        identities: Sequence[str],
        limit: int,
        max_points: int | None = None,
    ) -> Record:
        if limit < 1 or limit > 200:
            raise DomainError("invalid_input", "Trajectory page size must be between 1 and 200")
        if not identities:
            return {"items": [], "next_cursor": None}
        token = uuid4().hex
        with self._lock:
            self._trajectory_requests[token] = list(identities)
            self._trajectory_requests.move_to_end(token)
            while len(self._trajectory_requests) > TRAJECTORY_REQUEST_LIMIT:
                self._trajectory_requests.popitem(last=False)
        return self._trajectory_page(token, 0, limit, max_points)

    def trajectory_page(
        self,
        cursor: str,
        limit: int,
        max_points: int | None = None,
    ) -> Record:
        token, separator, offset_text = cursor.partition(".")
        if not separator or not offset_text.isdigit():
            raise DomainError("cursor_invalid", "Trajectory cursor is invalid")
        with self._lock:
            identities = self._trajectory_requests.get(token)
            if identities is None:
                raise DomainError("cursor_invalid", "Trajectory cursor has expired")
            self._trajectory_requests.move_to_end(token)
        return self._trajectory_page(token, int(offset_text), limit, max_points)

    def _trajectory_page(
        self,
        token: str,
        offset: int,
        limit: int,
        max_points: int | None = None,
    ) -> Record:
        if limit < 1 or limit > 200:
            raise DomainError("invalid_input", "Trajectory page size must be between 1 and 200")
        with self._lock:
            identities = self._trajectory_requests.get(token)
            if identities is None:
                raise DomainError("cursor_invalid", "Trajectory cursor has expired")
        selected = identities[offset : offset + limit]
        deadline = time.monotonic() + self.wait_seconds
        prepared = self._prepare_analyses(selected)
        items = [self._trajectory_item(item, deadline, max_points) for item in prepared]
        next_offset = offset + len(items)
        next_cursor = f"{token}.{next_offset}" if next_offset < len(identities) else None
        page: Record = {"items": items, "next_cursor": next_cursor}
        if max_points is not None:
            page["max_points"] = max_points
        return page

    def _trajectory_item(
        self,
        prepared: Record,
        deadline: float,
        max_points: int | None = None,
    ) -> Record:
        prepared = self._await_analysis(prepared, deadline)
        item = {
            "battery_id": prepared["battery_id"],
            "source_id": prepared["source_id"],
            "file_name": prepared["file_name"],
            "label": prepared["label"],
            "content_sha256": None,
            "metadata": None,
            "points": None,
            "status": prepared["state"],
            "reason": prepared["error"],
        }
        if prepared["state"] == "ready":
            analysis = prepared["analysis"]
            item["content_sha256"] = analysis["content_sha256"]
            item["metadata"] = analysis["metadata"]
            item["points"], counts = _trajectory_points(analysis["trajectory"], max_points)
            if counts is not None:
                item["point_counts"] = counts
        return item

    # Worker results ----------------------------------------------------------

    def _apply(self, task: AnalysisTask, result: Record) -> None:
        if result.get("status") == "failed":
            raise WorkerFailure(str(result.get("error") or "Worker reported a failure"))
        action = task.request.get("action")
        if action == "analyze":
            self._store_analysis(task, result)
        elif action in {"samples", "incremental"}:
            self._store_cycle(task, result)
        else:
            raise WorkerFailure(f"Unexpected worker action: {action!r}")

    def _task_job(self, task: AnalysisTask) -> tuple[str, str] | None:
        """Membership to record when this task finishes.

        A task that outlived a cancel or a replacement job no longer belongs to
        the current scope, so it must not resurrect that scope's counters.
        """
        if task.job_id is None or task.job_id != self._job_key:
            return None
        return task.job_id, "done"

    def _store_analysis(self, task: AnalysisTask, result: Record) -> None:
        battery_id = task.battery_id
        if battery_id is None:
            raise WorkerFailure("Analyze task has no battery identity")
        _, _, path = self._target(battery_id)
        stamp = _stamp(path)
        content_sha256 = result.get("content_sha256")
        if not isinstance(content_sha256, str) or len(content_sha256) != 64:
            raise WorkerFailure("Worker returned no content digest")
        job = self._task_job(task)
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

    def _record_failure(self, task: AnalysisTask, message: str) -> None:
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
                    job=self._task_job(task),
                )
        except Exception:
            LOGGER.exception("Failed to record a battery analysis failure")
