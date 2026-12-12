"""Bulk analysis indexing and the job scope/counters it keeps in storage."""

from __future__ import annotations

import logging
import time
from collections.abc import Sequence
from pathlib import Path, PurePosixPath

from batteryland.common.errors import DomainError
from batteryland.datasets.batteries.pipeline.queue import (
    STORAGE_RETRIES,
    STORAGE_RETRY_SECONDS,
    AnalysisJobs,
    AnalysisQueue,
)
from batteryland.datasets.batteries.pipeline.tasks import BULK, file_stamp
from batteryland.datasets.batteries.reading.labels import DatasetLabelResolver
from batteryland.db.contracts import Record, UnitOfWorkFactory

# Keep the pre-split logger name so moved log records stay byte-identical.
LOGGER = logging.getLogger("batteryland.datasets.analysis.service")


class AnalysisIndexing:
    """Queue every in-scope battery that is missing, stale or changed."""

    def __init__(
        self,
        units: UnitOfWorkFactory,
        source_roots: dict[str, Path],
        labels: DatasetLabelResolver,
        queue: AnalysisQueue,
        jobs: AnalysisJobs,
    ) -> None:
        self.units = units
        self.source_roots = source_roots
        self.labels = labels
        self.queue = queue
        self.jobs = jobs

    def status(self) -> Record:
        snapshot = self.queue.snapshot(lambda: self.jobs.current)
        active_records = snapshot["active_records"]
        with self.units() as unit:
            counts = unit.analysis.counts()
            scope = snapshot["job"]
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
        state = (
            "paused" if snapshot["paused"] else ("running" if snapshot["live_pending"] else "idle")
        )
        # Analyze tasks always have a stored status row, so the queue length comes
        # from storage and is stable mid-enqueue and after a restart. Only live
        # cycle projections (which have no status row) are added from memory, and
        # running analyze tasks are removed from the wait.
        queued = (
            max(0, int(counts.get("queued", 0)) - snapshot["active_analyze"])
            + snapshot["memory_waiting"]
        )
        current = dict(active_records[0]) if active_records else None
        active_files = [
            str(record["file_name"]) for record in active_records if record.get("file_name")
        ]
        return {
            "state": state,
            "queued": queued,
            "active": len(active_records),
            "active_files": active_files,
            "workers": self.queue.workers,
            "total": counts["total"],
            "analyzed": counts["analyzed"],
            "failed": counts["failed"],
            "pending": max(0, counts["total"] - counts["analyzed"] - counts["failed"]),
            "current": current,
            "error": snapshot["storage_error"],
            "job": job,
        }

    def pause(self) -> Record:
        self.queue.pause()
        return self.status()

    def resume(self) -> Record:
        self.queue.resume()
        return self.status()

    def cancel(self) -> Record:
        """Drop every queued index task; already-running workers finish normally.

        Queued status markers left behind by the cancelled job are settled so a
        later normal recheck does not rebuild batteries that are already current.
        The job's membership and the current-job pointer are cleared in the same
        transaction, so a restart can never resurrect their counters.
        """
        self.queue.discard_all()
        scope = self.jobs.current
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
        self.jobs.clear()
        return self.status()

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

    def enqueue(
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
        scope, switched = self.jobs.begin(job_id)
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
                stamp = file_stamp(path)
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
        return self.status()

    def _enqueue_bulk(
        self,
        target: Record,
        path: Path,
        stamp: Sequence[int],
        *,
        job_id: str | None = None,
    ) -> None:
        folder = PurePosixPath(target["relative_key"]).parent.name
        self.queue.enqueue(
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
