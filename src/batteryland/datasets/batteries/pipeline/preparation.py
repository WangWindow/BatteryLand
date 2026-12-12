"""Prepare, await and deduplicate the analyses behind a battery read."""

from __future__ import annotations

import time
from collections.abc import Sequence
from pathlib import Path, PurePosixPath

from batteryland.common.errors import DomainError
from batteryland.common.file_contracts import SourceFiles
from batteryland.common.storage import require_within
from batteryland.datasets.batteries.contract import SCHEMA_VERSION
from batteryland.datasets.batteries.pipeline.queue import AnalysisQueue
from batteryland.datasets.batteries.pipeline.tasks import ON_DEMAND, file_stamp
from batteryland.datasets.batteries.reading.labels import DatasetLabelResolver
from batteryland.db.contracts import Record, UnitOfWorkFactory


class AnalysisPreparation:
    """Resolve battery identities and queue the analysis of stale or changed files."""

    def __init__(
        self,
        units: UnitOfWorkFactory,
        files: SourceFiles,
        source_roots: dict[str, Path],
        labels: DatasetLabelResolver,
        queue: AnalysisQueue,
        wait_seconds: float,
    ) -> None:
        self.units = units
        self.files = files
        self.source_roots = source_roots
        self.labels = labels
        self.queue = queue
        self.wait_seconds = wait_seconds

    def target(self, battery_id: str) -> tuple[Record, Record, Path]:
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

    def label(self, battery: Record, root_alias: str | None) -> float | None:
        folder = PurePosixPath(battery["relative_key"]).parent.name
        return self.labels.label(root_alias, folder, battery["file_name"])

    def ready_analysis(self, battery_id: str, path: Path, stamp: list[int]):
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

    def prepare_analysis(self, battery_id: str, *, use_fingerprint: bool) -> Record:
        battery, source, path = self.target(battery_id)
        label = self.label(battery, source["root_alias"])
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
        stamp = file_stamp(path)
        analysis = self.ready_analysis(battery_id, path, stamp)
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
        if not self.queue.has_pending(key):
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
        self.queue.enqueue(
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
        return base | {
            "state": "running" if self.queue.is_active(battery_id) else "queued",
            "analysis": None,
            "error": None,
        }

    def prepare_analyses(self, battery_ids: Sequence[str]) -> list[Record]:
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
                stamps[battery_id] = file_stamp(root / battery["relative_key"])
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
                "label": self.label(battery, source.get("root_alias")),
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
            prepared.append(self.prepare_analysis(battery_id, use_fingerprint=True))
        return prepared

    def await_analysis(self, prepared: Record, deadline: float | None) -> Record:
        if prepared["state"] not in {"queued", "running"}:
            return prepared
        if deadline is None:
            remaining = self.wait_seconds
        else:
            remaining = max(0.0, deadline - time.monotonic())
        key = ("analyze", prepared["battery_id"])
        task = self.queue.pending(key)
        if task is None:
            # A persisted queued status without a live task may survive a restart.
            renewed = self.prepare_analysis(prepared["battery_id"], use_fingerprint=False)
            if renewed["state"] not in {"queued", "running"}:
                return renewed
            task = self.queue.pending(key)
        if task is not None:
            task.event.wait(remaining)
        elif remaining:
            time.sleep(min(remaining, 0.1))
        _, _, path = self.target(prepared["battery_id"])
        if not path.is_file():
            return prepared | {"state": "missing", "error": None}
        stamp = file_stamp(path)
        analysis = self.ready_analysis(prepared["battery_id"], path, stamp)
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

    def resolve_analysis(self, battery_id: str, deadline: float | None) -> Record:
        return self.await_analysis(
            self.prepare_analysis(battery_id, use_fingerprint=True), deadline
        )

    def duplicate_count(self, content_sha256: str, battery_id: str) -> int:
        """Number of other linked battery rows that share this content digest."""
        with self.units() as unit:
            return unit.analysis.duplicate_count(content_sha256, battery_id)
