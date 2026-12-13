"""Read a federated room's files into the API's finite, named shapes.

The room controller owns the files; the platform only reads them.  A missing,
malformed or non-finite value must never turn a status request into an error,
so every reader here is tolerant and every number is checked before it reaches
a response model.
"""

from __future__ import annotations

import json
import math
from collections.abc import Mapping
from pathlib import Path
from typing import Any, Protocol

from batteryland.common.types import Record

CLIENT_ROOT_NAME = "federated-clients"
ROOM_STATUS_NAME = "status.json"
ROOM_RESULT_NAME = "federated-room-result.json"
CLIENT_SUMMARY_NAME = "federated-client.json"
ROOM_STATES = frozenset({"creating", "waiting", "training", "completed", "failed", "interrupted"})
END_STATES = frozenset({"completed", "failed", "interrupted"})


class ProcessReceipts(Protocol):
    """The one training-run lookup the room directory needs."""

    def process_receipt(self, experiment_id: str) -> dict[str, Any] | None: ...


def room_directory(training_runs: ProcessReceipts, experiment_id: str) -> Path | None:
    """Return the started run's safe room directory, or ``None`` before start."""
    receipt = training_runs.process_receipt(experiment_id)
    if receipt is None:
        return None
    value = receipt.get("directory")
    if not isinstance(value, str) or not value.strip():
        return None
    directory = Path(value).expanduser()
    if not directory.is_absolute() or directory.is_symlink() or not directory.is_dir():
        return None
    return directory.resolve()


def read_json_file(path: Path) -> object | None:
    """Read one regular, non-symlink JSON file; anything else is absent."""
    if path.is_symlink() or not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except OSError, ValueError:
        return None


def read_status(directory: Path) -> Record | None:
    value = read_json_file(directory / ROOM_STATUS_NAME)
    return value if isinstance(value, dict) else None


def read_room_result(directory: Path) -> Record | None:
    value = read_json_file(directory / ROOM_RESULT_NAME)
    return value if isinstance(value, dict) else None


def read_client_summary(directory: Path) -> Record | None:
    value = read_json_file(directory / CLIENT_SUMMARY_NAME)
    return value if isinstance(value, dict) else None


def status_phase(status: Mapping[str, object] | None) -> str | None:
    """The controller phase, ``creating`` once started but not yet reported."""
    if status is None:
        return None
    phase = status.get("phase")
    if isinstance(phase, str) and phase in ROOM_STATES:
        return phase
    declared = status.get("status")
    if isinstance(declared, str) and declared in ROOM_STATES:
        return declared
    return "creating"


def status_integer(status: Mapping[str, object] | None, key: str, default: int) -> int:
    value = status.get(key) if status is not None else None
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return default
    return value


def status_error(status: Mapping[str, object] | None) -> str | None:
    error = status.get("error") if status is not None else None
    return error.strip() if isinstance(error, str) and error.strip() else None


def finite_number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def _round_number(value: object) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        return None
    return value


def _samples(value: object) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return None
    return value


def _metrics(value: object) -> dict[str, float]:
    if not isinstance(value, Mapping):
        return {}
    result: dict[str, float] = {}
    for name, raw in value.items():
        number = finite_number(raw)
        if isinstance(name, str) and number is not None:
            result[name] = number
    return result


def _stage_metrics(metrics: Mapping[str, float], prefix: str) -> dict[str, float]:
    """Map ``val_<m>`` to ``validation.<m>`` (and ``test_`` likewise)."""
    result: dict[str, float] = {}
    for name in sorted(metrics):
        if name.startswith(prefix) and len(name) > len(prefix):
            result[name[len(prefix) :]] = metrics[name]
    return result


def _mean(values: list[float]) -> float | None:
    if not values:
        return None
    try:
        value = math.fsum(values) / len(values)
    except OverflowError:
        return None
    return value if math.isfinite(value) else None


def _loss_mean(clients: Mapping[str, Mapping[str, float]]) -> dict[str, float]:
    if not clients:
        return {}
    losses = [metrics.get("loss") for metrics in clients.values()]
    if any(loss is None for loss in losses):
        return {}
    value = _mean([loss for loss in losses if loss is not None])
    return {} if value is None else {"loss": value}


def _stage_mean(clients: Mapping[str, Mapping[str, float]], prefix: str) -> dict[str, float]:
    grouped: dict[str, list[float]] = {}
    for metrics in clients.values():
        for name, value in metrics.items():
            if name.startswith(prefix) and len(name) > len(prefix):
                grouped.setdefault(name[len(prefix) :], []).append(value)
    result: dict[str, float] = {}
    for name, values in sorted(grouped.items()):
        value = _mean(values)
        if value is not None:
            result[name] = value
    return result


def _client_metrics(record: Mapping[str, object]) -> dict[str, dict[str, float]]:
    raw = record.get("client_metrics")
    if not isinstance(raw, Mapping):
        return {}
    return {
        name: _metrics(metrics)
        for name, metrics in raw.items()
        if isinstance(name, str) and isinstance(metrics, Mapping)
    }


def room_rounds(result: object) -> list[Record]:
    """The room's metrics rows, derived from the round's uploaded client metrics."""
    if not isinstance(result, Mapping):
        return []
    raw = result.get("round_results")
    if not isinstance(raw, list):
        return []
    rows: dict[int, Record] = {}
    for item in raw:
        if not isinstance(item, Mapping):
            continue
        number = _round_number(item.get("round"))
        if number is None or number in rows:
            continue
        clients = _client_metrics(item)
        rows[number] = {
            "round": number,
            "train": _loss_mean(clients),
            "validation": _stage_mean(clients, "val_"),
            "test": _stage_mean(clients, "test_"),
        }
    return [rows[number] for number in sorted(rows)]


def _summary_rounds(summary: object) -> dict[int, Record]:
    if not isinstance(summary, Mapping):
        return {}
    raw = summary.get("rounds")
    if not isinstance(raw, list):
        return {}
    rounds: dict[int, Record] = {}
    for item in raw:
        if not isinstance(item, Mapping):
            continue
        number = _round_number(item.get("round"))
        if number is None or number in rounds:
            continue
        rounds[number] = {
            "samples": _samples(item.get("samples")),
            "seconds": finite_number(item.get("seconds")),
            "metrics": _metrics(item.get("metrics")),
        }
    return rounds


def client_rounds(client: str, result: object, summary: object) -> list[Record]:
    """Merge the room's uploaded metrics with the client's local round history."""
    server: dict[int, dict[str, float]] = {}
    if isinstance(result, Mapping):
        raw = result.get("round_results")
        if isinstance(raw, list):
            for item in raw:
                if not isinstance(item, Mapping):
                    continue
                number = _round_number(item.get("round"))
                if number is None or number in server:
                    continue
                server[number] = _client_metrics(item).get(client, {})
    local = _summary_rounds(summary)
    rows: list[Record] = []
    for number in sorted(set(server) | set(local)):
        uploaded = server.get(number, {})
        recorded = local.get(number, {})
        metrics = dict(recorded.get("metrics", {})) if isinstance(recorded, Mapping) else {}
        metrics.update(uploaded)
        rows.append(
            {
                "round": number,
                "samples": recorded.get("samples") if isinstance(recorded, Mapping) else None,
                "loss": metrics.get("loss"),
                "validation": _stage_metrics(metrics, "val_"),
                "test": _stage_metrics(metrics, "test_"),
                "seconds": recorded.get("seconds") if isinstance(recorded, Mapping) else None,
            }
        )
    return rows


def client_final(summary: object) -> Record | None:
    if not isinstance(summary, Mapping):
        return None
    final = summary.get("final")
    if not isinstance(final, Mapping):
        return None
    number = _round_number(final.get("round"))
    if number is None:
        return None
    metrics = _metrics(final.get("metrics"))
    return {
        "round": number,
        "validation": _stage_metrics(metrics, "val_"),
        "test": _stage_metrics(metrics, "test_"),
    }


def client_samples(rounds: list[Record]) -> int | None:
    """The sample count of the client's latest recorded round."""
    for row in reversed(rounds):
        samples = _samples(row.get("samples"))
        if samples is not None:
            return samples
    return None


__all__ = [
    "CLIENT_ROOT_NAME",
    "CLIENT_SUMMARY_NAME",
    "END_STATES",
    "ROOM_RESULT_NAME",
    "ROOM_STATES",
    "ROOM_STATUS_NAME",
    "client_final",
    "client_rounds",
    "client_samples",
    "finite_number",
    "read_client_summary",
    "read_room_result",
    "read_status",
    "room_directory",
    "room_rounds",
    "status_error",
    "status_integer",
    "status_phase",
]
