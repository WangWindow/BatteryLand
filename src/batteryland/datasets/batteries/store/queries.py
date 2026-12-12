"""Read-side analysis queries: summaries, cycle pages and trajectory pages."""

from __future__ import annotations

import hashlib
import json
import threading
import time
from collections import OrderedDict
from collections.abc import Sequence
from uuid import uuid4

from batteryland.common.errors import DomainError
from batteryland.datasets.batteries.contract import MAX_SAMPLE_POINTS
from batteryland.datasets.batteries.pipeline.preparation import AnalysisPreparation
from batteryland.datasets.batteries.pipeline.queue import AnalysisQueue
from batteryland.datasets.batteries.pipeline.tasks import ON_DEMAND
from batteryland.datasets.batteries.reading.downsample import downsample_series
from batteryland.db.contracts import Record, UnitOfWorkFactory

TRAJECTORY_REQUEST_LIMIT = 64
SAMPLE_PARAMS = {"max_points": MAX_SAMPLE_POINTS}
INCREMENTAL_PARAMS = {"algorithm": 1}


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


def _params_hash(params: Record) -> str:
    encoded = json.dumps(params, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(encoded).hexdigest()[:16]


class AnalysisQueries:
    """Serve battery analyses and cycle projections from the platform identities."""

    def __init__(
        self,
        units: UnitOfWorkFactory,
        preparation: AnalysisPreparation,
        queue: AnalysisQueue,
        wait_seconds: float,
    ) -> None:
        self.units = units
        self.preparation = preparation
        self.queue = queue
        self.wait_seconds = wait_seconds
        self._lock = threading.Lock()
        self._trajectory_requests: OrderedDict[str, list[str]] = OrderedDict()

    def summary(self, battery_id: str) -> Record:
        prepared = self.preparation.resolve_analysis(
            battery_id, time.monotonic() + self.wait_seconds
        )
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
            "duplicate_count": self.preparation.duplicate_count(
                analysis["content_sha256"], battery_id
            ),
            "error": None,
        }

    def cycles(
        self,
        battery_id: str,
        start: int,
        end: int | None,
        max_points: int | None = None,
    ) -> tuple[str, Record]:
        prepared = self.preparation.resolve_analysis(
            battery_id, time.monotonic() + self.wait_seconds
        )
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
        prepared = self.preparation.prepare_analysis(battery_id, use_fingerprint=True)
        if prepared["state"] == "failed":
            raise DomainError("conflict", prepared["error"] or "Battery analysis failed")
        if prepared["state"] == "missing":
            raise DomainError("not_found", "Battery source file is unavailable")
        prepared = self.preparation.await_analysis(prepared, time.monotonic() + self.wait_seconds)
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
        battery, source, path = self.preparation.target(battery_id)
        task = self.queue.enqueue(
            (kind, content_sha256, params_hash, cycle),
            {
                "action": request["action"],
                "path": str(path),
                "root": str(self.preparation.source_roots[source["root_alias"]].resolve()),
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
        prepared = self.preparation.prepare_analyses(selected)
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
        prepared = self.preparation.await_analysis(prepared, deadline)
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
