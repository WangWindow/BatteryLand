"""Standalone worker that turns one trusted BatteryLife pickle into JSON results.

The API invokes this module as ``python -m batteryland.datasets.batteries.pipeline.worker
<request.json>``. The worker unpickles in this short-lived process only, writes a
result JSON next to the request, and exits non-zero with a JSON error on failure.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any

try:
    import resource
except ImportError:  # pragma: no cover - non-POSIX hosts
    resource = None

from batteryland.common.atomic import replace_json
from batteryland.common.storage import require_within
from batteryland.datasets.batteries import contract
from batteryland.datasets.batteries.audit import quality
from batteryland.datasets.batteries.reading import cell_io, incremental, rules

DEFAULT_MEMORY_LIMIT = 8 * 1024**3
NICE_INCREMENT = 10


class WorkerError(Exception):
    """A request the worker cannot honour, reported as structured JSON."""


def _write_json(path: Path, value: dict[str, Any]) -> None:
    replace_json(path, value)


def _result_path(request_path: Path, request: dict[str, Any]) -> Path:
    configured = request.get("result")
    if isinstance(configured, str) and configured:
        return Path(configured)
    return request_path.with_suffix(".result.json")


def _restrict_resources(request: dict[str, Any]) -> None:
    if resource is None or not hasattr(resource, "RLIMIT_AS"):
        raise WorkerError(
            "This host cannot apply the analysis memory limit (RLIMIT_AS is unavailable)"
        )
    if not hasattr(os, "nice"):
        raise WorkerError(
            "This host cannot lower the analysis worker priority (os.nice is unavailable)"
        )
    try:
        os.nice(NICE_INCREMENT)
    except OSError:
        pass
    limit = request.get("memory_limit")
    if not isinstance(limit, int) or limit <= 0:
        limit = DEFAULT_MEMORY_LIMIT
    soft, hard = resource.getrlimit(resource.RLIMIT_AS)
    if hard != resource.RLIM_INFINITY:
        limit = min(limit, hard)
    if soft == resource.RLIM_INFINITY or soft > limit:
        resource.setrlimit(resource.RLIMIT_AS, (limit, hard))


def _cell_path(request: dict[str, Any]) -> Path:
    root_value, path_value = request.get("root"), request.get("path")
    if not isinstance(root_value, str) or not isinstance(path_value, str):
        raise WorkerError("Request needs an allowed root and a file path")
    root = Path(root_value).resolve()
    path = Path(path_value).resolve()
    if not require_within(path, root):
        raise WorkerError("Requested file is outside the allowed root")
    if not path.is_file():
        raise WorkerError("Requested file does not exist")
    return path


def _cycle(data: dict[str, Any], request: dict[str, Any]) -> tuple[list, int]:
    cycles = cell_io.require_cycle_data(data)
    index = request.get("index")
    if not isinstance(index, int) or isinstance(index, bool):
        raise WorkerError("Request needs an integer cycle index")
    if index < 0 or index >= len(cycles):
        raise WorkerError("Cycle index is out of range")
    return cycles, index


def _run(request: dict[str, Any]) -> dict[str, Any]:
    action = request.get("action")
    path = _cell_path(request)
    data, digest = cell_io.load_cell_with_digest(path)
    if action == "analyze":
        payload = rules.analysis_payload(
            data, str(request.get("source", "")), path.name, request.get("label")
        )
        payload.update(quality.cell_audit(data, request.get("label"), payload["metadata"]))
        payload["content_sha256"] = digest
        payload["schema_version"] = contract.SCHEMA_VERSION
        return payload
    if action == "samples":
        cycles, index = _cycle(data, request)
        max_points = request.get("max_points", contract.MAX_SAMPLE_POINTS)
        if not isinstance(max_points, int) or isinstance(max_points, bool) or max_points < 2:
            raise WorkerError("max_points must be an integer of at least 2")
        payload = rules.cycle_sample(cycles[index], index, max_points)
        payload["content_sha256"] = digest
        return payload
    if action == "incremental":
        cycles, index = _cycle(data, request)
        payload = incremental.cycle_incremental(cycles[index], index)
        payload["content_sha256"] = digest
        return payload
    raise WorkerError(f"Unsupported action: {action!r}")


def main(argv: list[str] | None = None) -> int:
    arguments = sys.argv[1:] if argv is None else argv
    if len(arguments) != 1:
        print(
            json.dumps({"status": "failed", "error": "Expected one request path"}), file=sys.stderr
        )
        return 2
    request_path = Path(arguments[0])
    try:
        request = json.loads(request_path.read_text("utf-8"))
    except (OSError, ValueError) as exc:
        print(json.dumps({"status": "failed", "error": str(exc)}), file=sys.stderr)
        return 2
    if not isinstance(request, dict):
        print(json.dumps({"status": "failed", "error": "Request must be a JSON object"}))
        return 2
    result_path = _result_path(request_path, request)
    try:
        _restrict_resources(request)
        result = _run(request)
    except Exception as exc:
        _write_json(
            result_path,
            {"status": "failed", "error": f"{type(exc).__name__}: {exc}"},
        )
        return 1
    _write_json(result_path, result)
    return 0


if __name__ == "__main__":
    sys.exit(main())
